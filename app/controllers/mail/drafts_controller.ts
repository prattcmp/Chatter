import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import { parseAddressList, type Address } from '#shared/mail/addresses'
import {
  forwardSubject,
  forwarded,
  quote,
  replyRecipients,
  replySubject,
  withSignature,
  type Original,
} from '#shared/mail/compose'
import Message from '#models/mail/message'
import MailAccount from '#models/mail/mail_account'
import type User from '#models/user'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { loadFiles } from '#services/mail/mailbox_view'
import { fullMessage } from '#services/mail/message_presenter'
import { composedHtmlToText, sanitizeComposedHtml, snippetOf } from '#shared/mail/message_html'
import { textToComposedHtml } from '#shared/mail/compose_html'
import {
  draftValidator,
  itemKeysValidator,
  newDraftValidator,
  sendValidator,
} from '#validators/mail/message'
import { NoRecipientsError, NoSenderError } from '#services/mail/mail_errors'
import { futureTime } from '#services/mail/scheduler'
import MailSeal from '#services/mail/mail_seal'

type DraftFields = {
  from?: number | null
  to?: string
  cc?: string
  bcc?: string
  subject?: string
  body?: string
  html?: string
}

/**
 * Writing mail. Everything being written is a draft, saved as you type, so
 * a message can move between the main window and its own window (or
 * another device) without losing a word. Sending turns the draft into the
 * Sent copy.
 */
export default class DraftsController {
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const input = await request.validateUsing(newDraftValidator)
    const draft = new Message()
    draft.fill({
      userId: user.id,
      folder: 'drafts',
      to: [],
      cc: [],
      bcc: [],
      replyTo: [],
      subject: '',
      textBody: '',
      snippet: '',
      isRead: true,
      isStarred: false,
      source: 'composed',
      date: DateTime.now(),
    })

    const accounts = await MailAccount.query().where('userId', user.id)

    let original: Message | null = null
    if (input.replyTo) {
      original = await Message.query()
        .where('userId', user.id)
        .where('id', input.replyTo)
        .preload('attachments')
        .firstOrFail()
      await MailSeal.release(original, input.keys)
      if (input.mode === 'forward') await MailSeal.openFiles(original)
      await this.startFrom(draft, original, input.mode ?? 'reply', accounts)
    }

    // From: what was asked, else the account the original came to, else the default account.
    const account =
      input.from !== undefined
        ? (accounts.find((a) => a.id === input.from) ?? null)
        : (accounts.find((a) => a.id === original?.mailAccountId) ??
          accounts.find((a) => a.isDefault && a.canSend) ??
          accounts.find((a) => a.canSend) ??
          null)
    draft.mailAccountId = account?.id ?? null
    if (input.body === undefined) draft.textBody = withSignature(draft.textBody, account?.signature)
    delete input.from

    const errors = await this.apply(draft, input, user)
    // The editor writes formatted text: it starts from this (quote and signature included).
    if (input.html === undefined && input.body === undefined) {
      draft.htmlBody = textToComposedHtml(draft.textBody)
    }
    if (errors) return response.unprocessableEntity({ errors })
    await draft.save()

    // A forward keeps the original's files.
    if (original && input.mode === 'forward') {
      for (const file of original.attachments) {
        await draft.related('attachments').create({
          filename: file.filename,
          contentType: file.contentType,
          size: file.size,
          contentId: file.contentId,
          content: file.content,
        })
      }
    }

    await loadFiles(draft)
    return response.created({ message: fullMessage(draft) })
  }

  async update({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const draft = await this.find(user, params.id)
    const { keys, ...input } = await request.validateUsing(draftValidator)
    await MailSeal.release(draft, keys)
    const errors = await this.apply(draft, input, user)
    if (errors) return response.unprocessableEntity({ errors })
    draft.date = DateTime.now()
    await draft.save()
    await loadFiles(draft)
    return { message: fullMessage(draft) }
  }

  /**
   * Saves what's in the form, if anything came with the request, then sends:
   * now, or later. Later is a time you picked (send later), or a few seconds
   * from now (the time you have to undo a send). Either way the message
   * waits in Scheduled, and app/services/scheduler.ts sends it.
   */
  async send({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const draft = await this.find(user, params.id)
    const { sendAt, delay, keys, ...input } = await request.validateUsing(sendValidator)
    await MailSeal.release(draft, keys)
    const errors = await this.apply(draft, input, user)
    if (errors) return response.unprocessableEntity({ errors })
    draft.sendError = null

    if (sendAt !== undefined || delay) {
      const at = sendAt !== undefined ? futureTime(sendAt) : DateTime.now().plus({ seconds: delay })
      if (!at) {
        return response.unprocessableEntity({
          errors: [{ field: 'sendAt', message: 'Pick a time in the future.' }],
        })
      }
      if (![...draft.to, ...draft.cc, ...draft.bcc].length) throw new NoRecipientsError()
      if (!draft.mailAccountId) throw new NoSenderError()
      await draft.load('attachments')
      // All of it has to open when it goes: better to find out now that it doesn't.
      await MailSeal.openFiles(draft)
      // Under keys known here, if it wasn't sealed until now.
      if (!draft.sealKey) await MailSeal.reseal(draft)
      await draft.save()
      MailSeal.hold(draft)
      draft.merge({ folder: 'scheduled', sendAt: at })
      await draft.save()
      await loadFiles(draft)
      return { message: fullMessage(draft), scheduled: true }
    }

    await draft.save()
    await MailDeliveryService.send(user, draft)
    await loadFiles(draft)
    return { message: fullMessage(draft) }
  }

  /**
   * Undo send, or don't send later after all: back to Drafts, unless it has
   * already started going.
   */
  async cancelSend({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const id = Number(params.id)
    const waiting = await Message.query()
      .where('userId', user.id)
      .where('id', id)
      .preload('attachments')
      .firstOrFail()
    const changed = await Message.query()
      .where('userId', user.id)
      .where('id', id)
      .where('folder', 'scheduled')
      .whereNotNull('sendAt')
      // A device has begun sending it.
      .whereNull('sendClaim')
      .update({ folder: 'drafts', sendAt: null, releasedKeys: null, sendBy: null })
    if (!Number(Array.isArray(changed) ? changed[0] : changed)) {
      const message = await Message.query().where('userId', user.id).where('id', id).firstOrFail()
      await loadFiles(message)
      return response.conflict({
        error: message.folder === 'sent' ? 'It has already been sent.' : 'It’s being sent now.',
        message: fullMessage(message),
      })
    }
    const ownDevices = waiting.sendBy === 'devices'
    waiting.merge({ folder: 'drafts', sendAt: null, sendBy: null })
    // Sealed by a device, and never opened here: it goes back as it is.
    if (waiting.sealKey && !ownDevices) {
      // Under new keys: this server had the ones it was waiting with.
      await MailSeal.openHeld(waiting)
      await MailSeal.openFiles(waiting)
      await MailSeal.reseal(waiting)
    }
    await waiting.save()
    await loadFiles(waiting)
    return { message: fullMessage(waiting) }
  }

  /** A sent message (or any other) as a new draft, to change and send again. */
  async editAsNew({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { keys } = await request.validateUsing(itemKeysValidator)
    const original = await Message.query()
      .where('userId', user.id)
      .where('id', Number(params.id))
      .preload('attachments')
      .firstOrFail()
    await MailSeal.release(original, keys)
    await MailSeal.openFiles(original)
    const draft = await Message.create({
      userId: user.id,
      folder: 'drafts',
      to: original.to,
      cc: original.cc,
      bcc: original.bcc,
      replyTo: [],
      subject: original.subject,
      textBody: original.textBody,
      // Formatting carries over from mail written here; other mail starts as its text.
      htmlBody:
        original.source === 'composed' && original.htmlBody
          ? sanitizeComposedHtml(original.htmlBody)
          : textToComposedHtml(original.textBody),
      snippet: original.snippet,
      inReplyTo: original.inReplyTo,
      references: original.references,
      mailAccountId: original.folder === 'sent' ? original.mailAccountId : null,
      isRead: true,
      isStarred: false,
      source: 'composed',
      date: DateTime.now(),
    })
    for (const file of original.attachments) {
      await draft.related('attachments').create({
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        contentId: file.contentId,
        content: file.content,
      })
    }
    await loadFiles(draft)
    return response.created({ message: fullMessage(draft) })
  }

  private async startFrom(
    draft: Message,
    original: Message,
    mode: 'reply' | 'replyAll' | 'forward',
    accounts: MailAccount[]
  ) {
    const source: Original = {
      subject: original.subject,
      from: original.from,
      to: original.to,
      cc: original.cc,
      replyTo: original.replyTo,
      date: original.date.toISO()!,
      textBody: original.textBody,
    }
    if (mode === 'forward') {
      draft.subject = forwardSubject(original.subject)
      draft.textBody = forwarded(source)
      return
    }
    const own = accounts.map((a) => a.emailAddress).filter((a): a is string => !!a)
    const { to, cc } = replyRecipients(source, own, mode === 'replyAll')
    draft.to = to
    draft.cc = cc
    draft.subject = replySubject(original.subject)
    draft.textBody = quote(source)
    draft.inReplyTo = original.messageId
    draft.references = [original.references, original.messageId].filter(Boolean).join(' ') || null
  }

  /** Copies the form onto the draft. Returns field errors for addresses it can't read. */
  private async apply(draft: Message, input: DraftFields, user: User) {
    const errors: { field: string; message: string }[] = []
    if (input.from !== undefined) {
      if (input.from === null) draft.mailAccountId = null
      else {
        const account = await MailAccount.query()
          .where('userId', user.id)
          .where('id', input.from)
          .first()
        if (account?.byDevices) {
          // It would be in readable form here: such drafts come sealed (SealedDraftsController).
          const message = 'Update Chatter on this device to send from this mailbox.'
          errors.push({ field: 'from', message })
        } else if (account) draft.mailAccountId = account.id
        else errors.push({ field: 'from', message: 'Choose who it’s from.' })
      }
    }
    const list = (field: 'to' | 'cc' | 'bcc') => {
      const value = input[field]
      if (value === undefined) return
      const { addresses, invalid } = parseAddressList(value ?? '')
      if (invalid.length) {
        errors.push({ field, message: `Check this address: ${invalid[0]}` })
        return
      }
      draft[field] = addresses satisfies Address[]
    }
    list('to')
    list('cc')
    list('bcc')
    if (input.subject !== undefined) draft.subject = input.subject ?? ''
    if (input.html !== undefined) {
      draft.htmlBody = sanitizeComposedHtml(input.html ?? '')
      draft.textBody = composedHtmlToText(draft.htmlBody)
      draft.snippet = snippetOf(draft.textBody)
    } else if (input.body !== undefined) {
      // Plain text (older apps, the API): sent as text, with no formatting.
      draft.textBody = input.body ?? ''
      draft.htmlBody = null
      draft.snippet = snippetOf(draft.textBody)
    }
    return errors.length ? errors : null
  }

  private find(user: User, id: unknown) {
    return Message.query()
      .where('userId', user.id)
      .where('id', Number(id))
      .where('folder', 'drafts')
      .firstOrFail()
  }
}
