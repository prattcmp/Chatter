import type { HttpContext } from '@adonisjs/core/http'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { FOLDERS, type Folder } from '#shared/mail/folders'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import MailAccount from '#models/mail/mail_account'
import ImapWriter from '#services/mail/imap_writer'
import { DateTime } from 'luxon'
import MailComposer from 'nodemailer/lib/mail-composer'
import { formatAddress } from '#shared/mail/addresses'
import { parseListUnsubscribe } from '#shared/mail/unsubscribe'
import TrustedSender from '#models/mail/trusted_sender'
import Label from '#models/mail/label'
import CustomFolder from '#models/mail/custom_folder'
import { withLabelIds } from '#services/mail/labels'
import type { FlagColor } from '#shared/mail/flags'
import { fullMessage, listItem, unsubscribeOption } from '#services/mail/message_presenter'
import { remoteImageUrls } from '#services/mail/message_html'
import { fetchRemoteImages } from '#services/mail/remote_images'
import { safeFetch } from '#services/mail/safe_fetch'
import { futureTime, sqlTime } from '#services/mail/scheduler'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { SendFailedError } from '#services/mail/mail_errors'
import {
  bulkValidator,
  folderValidator,
  listValidator,
  messageLabelsValidator,
  muteValidator,
  showValidator,
  snoozeValidator,
  updateMessageValidator,
} from '#validators/mail/message'

/**
 * Reading and filing mail: the folder list's counts, a folder's messages,
 * one message, and moving, flagging and deleting.
 */
export default class MessagesController {
  /** Unread counts for the sidebar (Drafts counts everything in it). */
  async folders({ auth }: HttpContext) {
    const user = auth.getUserOrFail()
    const rows: { folder: Folder; total: number | string; unread: number | string }[] = await db
      .from('mail_messages')
      .where('user_id', user.id)
      .groupBy('folder')
      .select('folder')
      .count('* as total')
      .select(db.raw('sum(case when is_read then 0 else 1 end) as unread'))
    const counts = Object.fromEntries(FOLDERS.map((folder) => [folder, { total: 0, unread: 0 }]))
    for (const row of rows) {
      counts[row.folder] = { total: Number(row.total), unread: Number(row.unread ?? 0) }
    }
    return { folders: counts }
  }

  async index({ auth, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const {
      folder,
      label,
      customFolder,
      q,
      filter,
      page = 1,
    } = await request.validateUsing(listValidator, {
      data: request.qs(),
    })
    const query = Message.query().where('userId', user.id).withCount('attachments')
    if (folder === 'all') query.whereNotIn('folder', ['trash', 'junk'])
    else query.where('folder', folder)
    if (folder === 'custom') query.where('customFolderId', customFolder ?? 0)
    if (label) query.whereHas('labels', (labels) => labels.where('mail_labels.id', label))
    // Waiting messages: the next to go (or come back) first.
    if (folder === 'scheduled') query.orderBy('sendAt', 'asc')
    if (folder === 'snoozed') query.orderBy('snoozedUntil', 'asc')
    query.orderBy('date', 'desc').orderBy('id', 'desc')
    if (filter === 'unread') query.where('isRead', false)
    if (filter === 'starred') query.where('isStarred', true)
    if (filter === 'attachments') query.has('attachments')
    if (q) {
      // "!" escapes LIKE's wildcards the same way on SQLite and MySQL.
      const like = `%${q.replace(/[!%_]/g, (c) => `!${c}`)}%`
      query.where((search) => {
        search
          .whereRaw("subject like ? escape '!'", [like])
          .orWhereRaw("from_address like ? escape '!'", [like])
          .orWhereRaw("from_name like ? escape '!'", [like])
          .orWhereRaw("text_body like ? escape '!'", [like])
          .orWhereRaw("`to` like ? escape '!'", [like])
      })
    }
    const perPage = config.get<number>('email.pageSize')
    const result = await query.paginate(page, perPage)
    const listed = await withLabelIds(result.all())
    return {
      messages: listed.map(listItem),
      page: result.currentPage,
      hasMore: result.hasMorePages,
      total: result.total,
    }
  }

  /** One message. Opening it marks it read (not a draft: those are being written). */
  async show({ auth, params, request }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const { images } = await request.validateUsing(showValidator, { data: request.qs() })
    if (!message.isRead) {
      message.isRead = true
      await message.save()
    }
    await message.load('attachments')
    await withLabelIds([message])
    // The rest of the conversation, oldest first, and what filed it.
    const thread = message.threadKey
      ? await Message.query()
          .where('userId', message.userId)
          .where('threadKey', message.threadKey)
          .whereNot('id', message.id)
          .whereNot('folder', 'drafts')
          .withCount('attachments')
          .orderBy('date', 'asc')
          .limit(50)
      : []
    await withLabelIds(thread)
    const rule = message.filteredByRuleId ? await Rule.find(message.filteredByRuleId) : null
    const account = message.mailAccountId ? await MailAccount.find(message.mailAccountId) : null

    // Pictures from elsewhere: when asked this time, or always for a trusted sender.
    const trusted = message.fromAddress
      ? Boolean(
          await TrustedSender.query()
            .where('userId', message.userId)
            .where('address', message.fromAddress.toLowerCase())
            .first()
        )
      : false
    let remoteImages: Map<string, string> | undefined
    if (message.htmlBody && !message.isDraft && (images || trusted)) {
      remoteImages = await fetchRemoteImages(remoteImageUrls(message.htmlBody))
    }
    return {
      message: {
        ...fullMessage(message, { remoteImages }),
        senderTrusted: trusted,
        thread: thread.map(listItem),
        filteredBy:
          rule && rule.userId === message.userId ? { id: rule.id, name: rule.name } : null,
        account: account ? { id: account.id, label: account.label } : null,
      },
    }
  }

  async update({ auth, params, request, response }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const changes = await request.validateUsing(updateMessageValidator)
    const custom =
      changes.folder === 'custom'
        ? await this.customFolder(message.userId, changes.customFolderId)
        : null
    if (changes.folder === 'custom' && !custom) {
      return response.unprocessableEntity({ error: 'Choose a folder.' })
    }
    if (changes.isRead !== undefined) message.isRead = changes.isRead
    if (changes.isStarred !== undefined) this.flag(message, changes.isStarred)
    if (changes.flagColor !== undefined) {
      this.flag(message, changes.flagColor !== null, changes.flagColor ?? undefined)
    }
    const moved = Boolean(
      changes.folder &&
      (changes.folder !== message.folder || (custom && custom.id !== message.customFolderId))
    )
    if (moved) this.move(message, changes.folder!, custom?.id)
    await message.save()
    ImapWriter.queueSync(message, { moved })
    await withLabelIds([message])
    return { message: listItem(message) }
  }

  /** Which of your labels a message has (replacing what it had). */
  async labels({ auth, params, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const message = await this.find(userId, params.id)
    const { labelIds } = await request.validateUsing(messageLabelsValidator)
    const mine = await Label.query().where('userId', userId).whereIn('id', labelIds)
    if (mine.length !== new Set(labelIds).size) {
      return response.unprocessableEntity({ error: 'That label doesn’t exist.' })
    }
    await message.related('labels').sync(mine.map((l) => l.id))
    // Stamped as changed, so on-device search copies pick it up.
    message.updatedAt = DateTime.now()
    await message.save()
    await withLabelIds([message])
    return { message: listItem(message) }
  }

  /** Out of Trash, back to where it was. */
  async restore({ auth, params }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    if (message.folder === 'trash') {
      const back = message.previousFolder ?? 'inbox'
      // A folder of your own that has since been deleted: the Inbox instead.
      message.folder = back === 'custom' && !message.customFolderId ? 'inbox' : back
      message.previousFolder = null
      await message.save()
      ImapWriter.queueSync(message, { moved: true })
    }
    return { message: listItem(message) }
  }

  /** To Trash; from Trash, gone for good. */
  async destroy({ auth, params }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    if (message.folder === 'trash') {
      ImapWriter.queueDelete(message)
      await message.delete()
      return { deleted: true }
    }
    this.move(message, 'trash')
    await message.save()
    ImapWriter.queueSync(message, { moved: true })
    return { deleted: false, message: listItem(message) }
  }

  /** The same change to several messages at once (the list's selection). */
  async bulk({ auth, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { ids, action, folder, until, flagColor, labelId, customFolderId } =
      await request.validateUsing(bulkValidator)
    const custom = folder === 'custom' ? await this.customFolder(userId, customFolderId) : null
    if (action === 'move' && folder === 'custom' && !custom) {
      return response.unprocessableEntity({ error: 'Choose a folder.' })
    }
    const label =
      action === 'label' || action === 'unlabel'
        ? await Label.query()
            .where('userId', userId)
            .where('id', labelId ?? 0)
            .first()
        : null
    if ((action === 'label' || action === 'unlabel') && !label) {
      return response.unprocessableEntity({ error: 'Choose a label.' })
    }
    const snoozeUntil = action === 'snooze' ? futureTime(until) : null
    if (action === 'snooze' && !snoozeUntil) {
      return response.unprocessableEntity({ error: 'Pick a time in the future.' })
    }
    const messages = await Message.query().where('userId', userId).whereIn('id', ids)
    let deleted = 0
    for (const message of messages) {
      let moved = false
      if (snoozeUntil) {
        if (this.snoozeOne(message, snoozeUntil)) await message.save()
        continue
      }
      if (label) {
        if (action === 'label') await message.related('labels').sync([label.id], false)
        else await message.related('labels').detach([label.id])
        message.updatedAt = DateTime.now()
        await message.save()
        continue
      }
      if (action === 'read') message.isRead = true
      if (action === 'unread') message.isRead = false
      if (action === 'star') this.flag(message, true, flagColor)
      if (action === 'unstar') this.flag(message, false)
      if (
        action === 'move' &&
        folder &&
        (folder !== message.folder || (custom && custom.id !== message.customFolderId))
      ) {
        this.move(message, folder, custom?.id)
        moved = true
      }
      if (action === 'delete') {
        if (message.folder === 'trash') {
          ImapWriter.queueDelete(message)
          await message.delete()
          deleted++
          continue
        }
        this.move(message, 'trash')
        moved = true
      }
      await message.save()
      ImapWriter.queueSync(message, { moved })
    }
    return { changed: messages.length, deleted }
  }

  /**
   * Out of the way until a time, then back in the Inbox, unread. Snoozed is
   * Chatter's own folder: on an IMAP server the message stays where it was
   * (other mail apps still see it there) until it comes back.
   */
  async snooze({ auth, params, request, response }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const { until } = await request.validateUsing(snoozeValidator)
    const at = futureTime(until)
    if (!at) return response.unprocessableEntity({ error: 'Pick a time in the future.' })
    if (!this.snoozeOne(message, at)) {
      return response.unprocessableEntity({ error: 'Only received mail can be snoozed.' })
    }
    await message.save()
    return { message: listItem(message) }
  }

  /** Back to the Inbox now, as it is (read or not). */
  async unsnooze({ auth, params }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    if (message.folder === 'snoozed') {
      this.move(message, 'inbox')
      await message.save()
      ImapWriter.queueSync(message, { moved: true })
    }
    return { message: listItem(message) }
  }

  /** A muted conversation leaves the Inbox, and its new replies go straight to Archive. */
  async mute({ auth, params, request }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const { muted } = await request.validateUsing(muteValidator)
    const thread = message.threadKey
      ? await Message.query().where('userId', message.userId).where('threadKey', message.threadKey)
      : [message]
    for (const each of thread) {
      each.isMuted = muted
      const leave = muted && each.folder === 'inbox'
      if (leave) this.move(each, 'archive')
      await each.save()
      if (leave) ImapWriter.queueSync(each, { moved: true })
    }
    const fresh = thread.find((m) => m.id === message.id) ?? message
    return { message: listItem(fresh) }
  }

  /** Everything in a folder marked read (on IMAP servers too). */
  async markAllRead({ auth, params }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { folder } = await folderValidator.validate({ folder: params.folder })
    const unread = await Message.query()
      .where('userId', userId)
      .where('folder', folder)
      .where('isRead', false)
    // Stamped as changed, so on-device search copies pick it up.
    const mark = Message.query()
    await mark
      .where('userId', userId)
      .where('folder', folder)
      .where('isRead', false)
      .update({ isRead: true, updatedAt: sqlTime(mark, DateTime.now()) })
    ImapWriter.queueMarkRead(unread)
    return { changed: unread.length }
  }

  /** The message as a standard .eml file, for saving or opening in another mail app. */
  async eml({ auth, params, response }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    await message.load('attachments')
    const own = message.folder === 'sent' || message.isDraft || message.folder === 'scheduled'
    const raw = new MailComposer({
      from: message.from ? formatAddress(message.from) : undefined,
      to: message.to.map(formatAddress),
      cc: message.cc.map(formatAddress),
      // Bcc is only known (and only kept) for mail you wrote.
      bcc: own ? message.bcc.map(formatAddress) : undefined,
      replyTo: message.replyTo.map(formatAddress),
      subject: message.subject,
      text: message.textBody,
      html: message.htmlBody ?? undefined,
      messageId: message.messageId ?? undefined,
      inReplyTo: message.inReplyTo ?? undefined,
      references: message.references ?? undefined,
      date: message.date.toJSDate(),
      attachments: message.attachments.map((file) => ({
        filename: file.filename,
        contentType: file.contentType,
        content: Buffer.from(file.content),
        cid: file.contentId ?? undefined,
      })),
    }).compile()
    raw.keepBcc = own
    const file = await raw.build()
    const name =
      (message.subject || 'message').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'message'
    response.header('Content-Type', 'message/rfc822')
    response.header(
      'Content-Disposition',
      `attachment; filename="${name.slice(0, 80).replace(/[^\x20-\x7e]/g, '_')}.eml"; filename*=UTF-8''${encodeURIComponent(name.slice(0, 80))}.eml`
    )
    return response.send(file)
  }

  /**
   * Leaving a mailing list, the way its List-Unsubscribe header says: a
   * one-click POST from this server (RFC 8058), or an email sent from the
   * account the message came to. A list that only gives a web page is
   * opened by the app, in the browser.
   */
  async unsubscribe({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const message = await this.find(user.id, params.id)
    const option = unsubscribeOption(message)
    const parsed = parseListUnsubscribe(message.listUnsubscribe)
    if (!option)
      return response.unprocessableEntity({ error: 'This message has no way to unsubscribe.' })

    if (option.method === 'one-click') {
      try {
        const result = await safeFetch(parsed.web!, {
          method: 'POST',
          body: 'List-Unsubscribe=One-Click',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          maxBytes: 256 * 1024,
        })
        if (result.status >= 400) throw new Error(`The list answered ${result.status}.`)
      } catch (error) {
        logger.warn({ err: error, messageId: message.id }, 'Unsubscribing failed')
        return response.badGateway({
          error:
            "Couldn't unsubscribe: the mailing list's website didn't accept it. Try again later.",
        })
      }
      return { method: option.method, done: true }
    }

    if (option.method === 'email') {
      const email = parsed.email!
      const accounts = await MailAccount.query().where('userId', user.id)
      const account = accounts.find((a) => a.id === message.mailAccountId && a.canSend)
      if (!account) {
        throw new SendFailedError(
          'the account it came to has no outgoing (SMTP) server. Add one in Settings → Email → Accounts.'
        )
      }
      const request = await Message.create({
        userId: user.id,
        folder: 'drafts',
        to: [{ name: '', address: email.address }],
        cc: [],
        bcc: [],
        replyTo: [],
        subject: email.subject,
        textBody: email.body || 'unsubscribe',
        snippet: '',
        isRead: true,
        isStarred: false,
        source: 'composed',
        mailAccountId: account.id,
        date: DateTime.now(),
      })
      try {
        await MailDeliveryService.send(user, request)
      } catch (error) {
        await request.delete()
        throw error
      }
      return { method: option.method, done: true, to: email.address }
    }

    return { method: option.method, done: false, url: option.target }
  }

  /**
   * Blocking a sender: a rule, at the top of the list, that moves their mail
   * to Junk (it's in Settings → Rules, where deleting it unblocks them).
   * This message goes to Junk now.
   */
  async block({ auth, params }: HttpContext) {
    const user = auth.getUserOrFail()
    const message = await this.find(user.id, params.id)
    const address = message.fromAddress?.toLowerCase()
    if (!address) return { rule: null }
    const first = await Rule.query().where('userId', user.id).min('position as min').first()
    const rule = await Rule.create({
      userId: user.id,
      name: `Block ${address}`.slice(0, 100),
      enabled: true,
      match: 'any',
      conditions: [
        { field: 'from', op: 'is', value: address },
        { field: 'from', op: 'ends_with', value: `<${address}>` },
      ],
      actions: [{ type: 'move', folder: 'junk' }],
      stopProcessing: true,
      position: Number(first?.$extras.min ?? 1) - 1,
    })
    if (message.folder !== 'junk' && !message.isDraft && message.folder !== 'sent') {
      this.move(message, 'junk')
      message.filteredByRuleId = rule.id
      await message.save()
      ImapWriter.queueSync(message, { moved: true })
    }
    return { rule: { id: rule.id, name: rule.name }, message: listItem(message) }
  }

  /** Puts a received message in Snoozed until a time. False if it can't be snoozed. */
  private snoozeOne(message: Message, until: DateTime) {
    if (!['inbox', 'archive', 'junk', 'snoozed'].includes(message.folder)) return false
    message.previousFolder = null
    message.folder = 'snoozed'
    message.snoozedUntil = until
    return true
  }

  async emptyTrash({ auth }: HttpContext) {
    const messages = await Message.query()
      .where('userId', auth.getUserOrFail().id)
      .where('folder', 'trash')
    for (const message of messages) {
      ImapWriter.queueDelete(message)
      await message.delete()
    }
    return { deleted: messages.length }
  }

  /** Flags it (in `color`, or the color it had, or red) or takes the flag off. */
  private flag(message: Message, on: boolean, color?: FlagColor) {
    message.isStarred = on
    message.flagColor = on ? (color ?? message.flagColor ?? 'red') : null
  }

  private move(message: Message, folder: Folder, customFolderId?: number) {
    message.previousFolder = folder === 'trash' ? message.folder : null
    // Out of Trash, a message from one of your folders goes back to that folder.
    if (folder === 'trash' && message.folder !== 'custom') message.customFolderId = null
    message.folder = folder
    if (folder === 'custom') message.customFolderId = customFolderId ?? message.customFolderId
    else if (folder !== 'trash') message.customFolderId = null
    if (folder !== 'snoozed') message.snoozedUntil = null
  }

  /** One of the user's own folders, or null. */
  private customFolder(userId: number, id: number | undefined) {
    if (!id) return Promise.resolve(null)
    return CustomFolder.query().where('userId', userId).where('id', id).first()
  }

  private find(userId: number, id: unknown) {
    return Message.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
