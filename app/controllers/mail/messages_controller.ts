import type { HttpContext } from '@adonisjs/core/http'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import { isElsewhere, moveTo, mute, restoreFrom, setFlag, snoozeUntil } from '#shared/mail/filing'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import MailAccount from '#models/mail/mail_account'
import ImapWriter from '#services/mail/imap_writer'
import { DateTime } from 'luxon'
import MailComposer from 'nodemailer/lib/mail-composer'
import { formatAddress } from '#shared/mail/addresses'
import { parseListUnsubscribe } from '#shared/mail/unsubscribe'
import Label from '#models/mail/label'
import CustomFolder from '#models/mail/custom_folder'
import { labelIdsOf, withLabelIds } from '#services/mail/labels'
import ProtonFolders from '#services/mail/proton_mail/proton_folders'
import {
  folderCounts,
  inboxOnly,
  listPage,
  loadFiles,
  wholeMessage,
} from '#services/mail/mailbox_view'
import { listItem, unsubscribeOption } from '#services/mail/message_presenter'
import MailSeal from '#services/mail/mail_seal'
import { fetchRemoteImages } from '#services/mail/remote_images'
import { safeFetch } from '#services/mail/safe_fetch'
import { futureTime, sqlTime } from '#services/mail/scheduler'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { SendFailedError } from '#services/mail/mail_errors'
import {
  blockValidator,
  bulkValidator,
  folderValidator,
  imagesValidator,
  itemKeysValidator,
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
    return folderCounts(auth.getUserOrFail().id)
  }

  async index({ auth, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const {
      folder,
      label,
      customFolder,
      account,
      notify,
      q,
      filter,
      page = 1,
    } = await request.validateUsing(listValidator, {
      data: request.qs(),
    })
    const query = Message.query().where('userId', user.id)
    if (folder === 'all') query.whereNotIn('folder', ['trash', 'junk'])
    else query.where('folder', folder)
    if (account) query.where('mailAccountId', account)
    else if (folder === 'inbox') {
      const limit = await inboxOnly(user.id, notify ? 'notify' : 'inUnifiedInbox')
      limit(query)
    }
    if (folder === 'custom') query.where('customFolderId', customFolder ?? 0)
    if (label) query.whereHas('labels', (labels) => labels.where('mail_labels.id', label))
    // Waiting messages: the next to go (or come back) first.
    if (folder === 'scheduled') query.orderBy('sendAt', 'asc')
    if (folder === 'snoozed') query.orderBy('snoozedUntil', 'asc')
    query.orderBy('date', 'desc').orderBy('id', 'desc')
    if (filter === 'unread') query.where('isRead', false)
    if (filter === 'starred') query.where('isStarred', true)
    if (filter === 'attachments') query.has('attachments')
    // What's kept encrypted can't be searched here: the app searches its own copy.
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
    const { page: result } = await listPage(query, page, config.get<number>('email.pageSize'))
    return result
  }

  /**
   * One message. Opening it marks it read (not a draft: those are being
   * written), unless it's the app that looks at it (`peek`), not the person.
   */
  async show({ auth, params, request }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const { images, peek } = await request.validateUsing(showValidator, { data: request.qs() })
    if (!message.isRead && !peek) {
      message.isRead = true
      await message.save()
      // On its own server too, or the next sync would make it unread again.
      ImapWriter.queueSync(message)
    }
    await loadFiles(message)
    // Pictures from elsewhere: when asked this time, or always for a trusted sender.
    return { message: await wholeMessage(message, images ? 'always' : 'trusted') }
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
    if (changes.isStarred !== undefined) setFlag(message, changes.isStarred)
    if (changes.flagColor !== undefined) {
      setFlag(message, changes.flagColor !== null, changes.flagColor ?? undefined)
    }
    const moved = Boolean(changes.folder && isElsewhere(message, changes.folder, custom?.id))
    if (moved) moveTo(message, changes.folder!, custom?.id)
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
    const before = await labelIdsOf(message)
    const after = mine.map((l) => l.id)
    await message.related('labels').sync(after)
    // Stamped as changed, so on-device search copies pick it up.
    message.updatedAt = DateTime.now()
    await message.save()
    ProtonFolders.queueLabels(message, before, after)
    await withLabelIds([message])
    return { message: listItem(message) }
  }

  /** Out of Trash, back to where it was. */
  async restore({ auth, params }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    if (restoreFrom(message)) {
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
    moveTo(message, 'trash')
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
    const snoozed = action === 'snooze' ? futureTime(until) : null
    if (action === 'snooze' && !snoozed) {
      return response.unprocessableEntity({ error: 'Pick a time in the future.' })
    }
    const messages = await Message.query().where('userId', userId).whereIn('id', ids)
    let deleted = 0
    for (const message of messages) {
      let moved = false
      if (snoozed) {
        if (snoozeUntil(message, snoozed)) await message.save()
        continue
      }
      if (label) {
        const before = await labelIdsOf(message)
        if (action === 'label') await message.related('labels').sync([label.id], false)
        else await message.related('labels').detach([label.id])
        message.updatedAt = DateTime.now()
        await message.save()
        const after =
          action === 'label'
            ? [...new Set([...before, label.id])]
            : before.filter((id) => id !== label.id)
        ProtonFolders.queueLabels(message, before, after)
        continue
      }
      if (action === 'read') message.isRead = true
      if (action === 'unread') message.isRead = false
      if (action === 'star') setFlag(message, true, flagColor)
      if (action === 'unstar') setFlag(message, false)
      if (action === 'move' && folder && isElsewhere(message, folder, custom?.id)) {
        moveTo(message, folder, custom?.id)
        moved = true
      }
      if (action === 'delete') {
        if (message.folder === 'trash') {
          ImapWriter.queueDelete(message)
          await message.delete()
          deleted++
          continue
        }
        moveTo(message, 'trash')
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
    if (!snoozeUntil(message, at)) {
      return response.unprocessableEntity({ error: 'Only received mail can be snoozed.' })
    }
    await message.save()
    return { message: listItem(message) }
  }

  /** Back to the Inbox now, as it is (read or not). */
  async unsnooze({ auth, params }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    if (message.folder === 'snoozed') {
      moveTo(message, 'inbox')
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
      const leave = mute(each, muted)
      await each.save()
      if (leave) ImapWriter.queueSync(each, { moved: true })
    }
    const fresh = thread.find((m) => m.id === message.id) ?? message
    return { message: listItem(fresh) }
  }

  /**
   * Everything in a folder marked read (on IMAP servers too): just what its
   * list shows, so the Inbox's leaves alone the mailboxes that aren't in it.
   */
  async markAllRead({ auth, params, request }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { folder, account } = await folderValidator.validate({
      folder: params.folder,
      account: request.qs().account,
    })
    const limit = folder === 'inbox' && !account && (await inboxOnly(userId, 'inUnifiedInbox'))
    const listed = () => {
      const query = Message.query()
        .where('userId', userId)
        .where('folder', folder)
        .where('isRead', false)
      if (account) query.where('mailAccountId', account)
      return limit ? limit(query) : query
    }
    const unread = await listed()
    // Stamped as changed, so on-device search copies pick it up.
    const mark = listed()
    await mark.update({ isRead: true, updatedAt: sqlTime(mark, DateTime.now()) })
    ImapWriter.queueMarkRead(unread)
    return { changed: unread.length }
  }

  /**
   * Pictures from elsewhere, for a message only the app can read: fetched by
   * this server, so the sender doesn't see the device's address. It learns
   * the pictures' addresses, and nothing else about the message.
   */
  async images({ request }: HttpContext) {
    const { urls } = await request.validateUsing(imagesValidator)
    return { images: Object.fromEntries(await fetchRemoteImages(urls)) }
  }

  /**
   * The message as a standard .eml file, for saving or opening in another
   * mail app. For one kept encrypted, the app sends its keys (a POST).
   */
  async eml({ auth, params, request, response }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const { keys } = await request.validateUsing(itemKeysValidator, { data: request.body() })
    await MailSeal.release(message, keys)
    await message.load('attachments')
    await MailSeal.openFiles(message)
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
  async unsubscribe({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const message = await this.find(user.id, params.id)
    const { keys } = await request.validateUsing(itemKeysValidator)
    await MailSeal.release(message, keys)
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
      const leaving = await Message.create({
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
        await MailDeliveryService.send(user, leaving)
      } catch (error) {
        await leaving.delete()
        throw error
      }
      return { method: option.method, done: true, to: email.address }
    }

    return { method: option.method, done: false, url: option.target }
  }

  /**
   * Blocking a sender: a rule, at the top of the list, that moves their mail
   * to Junk (it's in Settings → Rules, where deleting it unblocks them).
   * This message goes to Junk now. For one kept encrypted, the app says whose
   * it is: a rule needs to know who to look out for.
   */
  async block({ auth, params, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const message = await this.find(user.id, params.id)
    const { address: given } = await request.validateUsing(blockValidator)
    const address = (message.sealKey ? given : message.fromAddress)?.toLowerCase()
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
      moveTo(message, 'junk')
      message.filteredByRuleId = rule.id
      await message.save()
      ImapWriter.queueSync(message, { moved: true })
    }
    return { rule: { id: rule.id, name: rule.name }, message: listItem(message) }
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

  /** One of the user's own folders, or null. */
  private customFolder(userId: number, id: number | undefined) {
    if (!id) return Promise.resolve(null)
    return CustomFolder.query().where('userId', userId).where('id', id).first()
  }

  private find(userId: number, id: unknown) {
    return Message.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
