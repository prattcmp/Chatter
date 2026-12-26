import { randomUUID } from 'node:crypto'
import { DateTime } from 'luxon'
import logger from '@adonisjs/core/services/logger'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { formatAddress, type Address } from '#shared/mail/addresses'
import Message from '#models/mail/message'
import type User from '#models/user'
import MailAccount from '#models/mail/mail_account'
import { threadKeyFor } from '#services/mail/mail_store'
import { composedHtmlForSending, textToHtml } from '#shared/mail/message_html'
import ContactsService from '#services/mail/contacts_service'
import ImapWriter from '#services/mail/imap_writer'
import { mailServerProblem } from '#services/mail/plain_errors'
import { NoRecipientsError, NoSenderError, SendFailedError } from '#services/mail/mail_errors'
import { withImap } from '#services/mail/imap_connection'
import { type MailTarget, smtpTarget } from '#services/mail/mail_connection'
import { runInBackground } from '#services/mail/background'
import { MailAuthExpired } from '#services/mail/mail_oauth_service'
import MailSeal from '#services/mail/mail_seal'

/**
 * Sends a draft from the mail account in its From line, through that
 * account's own SMTP server, and puts a copy in the account's Sent folder on
 * its IMAP server (except Gmail, Microsoft 365 and Proton, which keep one
 * themselves). Chatter has no
 * mail address to give out, and never sends anyone's mail itself.
 *
 * Then the draft becomes the Sent copy. If the SMTP server refuses it,
 * nothing changes: the draft stays a draft and no one got it.
 *
 * A draft kept encrypted must have been opened first (MailSeal.release).
 */
export default class MailDeliveryService {
  static async send(user: User, draft: Message) {
    const recipients = uniqueAddresses([...draft.to, ...draft.cc, ...draft.bcc])
    if (!recipients.length) throw new NoRecipientsError()

    await draft.load('attachments')
    await MailSeal.openFiles(draft)
    const account = draft.mailAccountId
      ? await MailAccount.query().where('id', draft.mailAccountId).where('userId', user.id).first()
      : null
    if (!account) throw new NoSenderError()
    if (!account.canSend) {
      throw new SendFailedError(
        `${account.label} has no outgoing (SMTP) server. Add one in Settings → Email → Accounts.`
      )
    }
    const from = account.sender(user.fullName)
    const messageId = `<${randomUUID()}@${domainOf(from.address)}>`
    const date = new Date()

    const options = {
      from: formatAddress(from),
      to: draft.to.map(formatAddress),
      cc: draft.cc.map(formatAddress),
      bcc: draft.bcc.map(formatAddress),
      replyTo: draft.replyTo.map(formatAddress),
      subject: draft.subject,
      text: draft.textBody,
      html: draft.htmlBody ? composedHtmlForSending(draft.htmlBody) : textToHtml(draft.textBody),
      messageId,
      date,
      inReplyTo: draft.inReplyTo ?? undefined,
      references: draft.references ?? undefined,
      attachments: draft.attachments.map((file) => ({
        filename: file.filename,
        contentType: file.contentType,
        content: Buffer.from(file.content),
        cid: file.contentId ?? undefined,
      })),
    }
    // What recipients get: built once, without the Bcc line.
    const raw = await new MailComposer(options).compile().build()

    await this.relay(account, from.address, recipients, raw)

    draft.merge({
      folder: 'sent',
      messageId,
      fromName: from.name || null,
      fromAddress: from.address,
      date: DateTime.fromJSDate(date),
      isRead: true,
      source: 'composed',
      threadKey: threadKeyFor(messageId, draft.inReplyTo, draft.references),
    })
    await draft.save()
    await ContactsService.recordSent(user.id, recipients)
    if (account.canFetch && !account.keepsSentCopy) {
      this.queueSentCopy(account, raw, draft.id)
    }
  }

  /** Puts the sent message in the account's Sent folder on its server, linked to the copy here. */
  private static queueSentCopy(account: MailAccount, raw: Buffer, messageId: number) {
    runInBackground(`sent copy for message ${messageId}`, async () => {
      const path = await ImapWriter.pathFor(account.id, 'sent')
      if (!path) return
      await withImap(account, async (client) => {
        const result = await client.append(path, raw, ['\\Seen'])
        if (result && result.uid) {
          await Message.query()
            .where('id', messageId)
            .update({ mailAccountId: account.id, imapPath: path, imapUid: result.uid })
        }
      })
    })
  }

  /**
   * A message Chatter writes for you (a vacation reply, an answer to an
   * invite), through the account's SMTP server. Not kept in Sent.
   */
  static deliverRaw(account: MailAccount, from: Address, to: Address[], raw: Buffer) {
    return this.relay(account, from.address, to, raw)
  }

  /** Through the account's SMTP server, logged in as its provider wants (mail_connection.ts). */
  static async relay(account: MailAccount, from: string, to: Address[], raw: Buffer) {
    let transport: ReturnType<typeof nodemailer.createTransport> | null = null
    let target: MailTarget | null = null
    try {
      target = await smtpTarget(account)
      const auth = target.auth
      transport = nodemailer.createTransport({
        host: target.host,
        ...(target.servername ? { tls: { servername: target.servername } } : {}),
        port: target.port,
        secure: target.secure,
        // The bridge is on loopback without TLS. An OAuth token never goes
        // out unencrypted (Microsoft's port 587 is STARTTLS).
        ...(account.provider === 'proton' ? { ignoreTLS: true } : {}),
        ...(account.isOAuth && !target.secure ? { requireTLS: true } : {}),
        ...(auth
          ? 'accessToken' in auth
            ? { auth: { type: 'OAuth2' as const, user: auth.user, accessToken: auth.accessToken } }
            : { auth: { user: auth.user, pass: auth.pass } }
          : {}),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      })
      await transport.sendMail({ envelope: { from, to: to.map((r) => r.address) }, raw })
    } catch (error) {
      logger.warn({ err: error, host: target?.label }, 'Sending failed')
      if (error instanceof MailAuthExpired) throw new SendFailedError(error.message)
      throw new SendFailedError(mailServerProblem(error, 'outgoing'))
    } finally {
      transport?.close()
    }
  }
}

function uniqueAddresses(list: Address[]) {
  const seen = new Set<string>()
  return list.filter((entry) => {
    const key = entry.address.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function domainOf(address: string) {
  return address.split('@')[1] || 'chatter.invalid'
}
