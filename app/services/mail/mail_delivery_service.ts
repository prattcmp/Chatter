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
import { composedHtmlForSending, textToHtml } from '#services/mail/message_html'
import ContactsService from '#services/mail/contacts_service'
import ImapWriter from '#services/mail/imap_writer'
import { mailServerProblem } from '#services/mail/plain_errors'
import { NoRecipientsError, NoSenderError, SendFailedError } from '#services/mail/mail_errors'
import { mailServer, withImap } from '#services/mail/imap_connection'
import { runInBackground } from '#services/mail/background'

type Smtp = {
  host: string
  port: number
  secure: boolean
  username?: string | null
  password?: string | null
}

/**
 * Sends a draft from the mail account in its From line, through that
 * account's own SMTP server, and puts a copy in the account's Sent folder on
 * its IMAP server (except Gmail, which keeps one itself). Chatter has no
 * mail address to give out, and never sends anyone's mail itself.
 *
 * Then the draft becomes the Sent copy. If the SMTP server refuses it,
 * nothing changes: the draft stays a draft and no one got it.
 */
export default class MailDeliveryService {
  static async send(user: User, draft: Message) {
    const recipients = uniqueAddresses([...draft.to, ...draft.cc, ...draft.bcc])
    if (!recipients.length) throw new NoRecipientsError()

    await draft.load('attachments')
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

    await this.relay(this.accountSmtp(account), from.address, recipients, raw)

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
    if (account.canFetch && !/(^|\.)gmail\.com$|googlemail\.com$/i.test(account.imapHost ?? '')) {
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
    return this.relay(this.accountSmtp(account), from.address, to, raw)
  }

  static accountSmtp(account: MailAccount): Smtp {
    return {
      host: account.smtpHost!,
      port: account.smtpPort ?? (account.smtpSecure ? 465 : 587),
      secure: account.smtpSecure,
      username: account.smtpUsername,
      password: account.smtpPassword,
    }
  }

  static async relay(smtp: Smtp, from: string, to: Address[], raw: Buffer) {
    let transport: ReturnType<typeof nodemailer.createTransport> | null = null
    try {
      const { address, servername } = await mailServer(smtp.host)
      transport = nodemailer.createTransport({
        host: address,
        ...(servername ? { tls: { servername } } : {}),
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.username && smtp.password
          ? { auth: { user: smtp.username, pass: smtp.password } }
          : {}),
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      })
      await transport.sendMail({ envelope: { from, to: to.map((r) => r.address) }, raw })
    } catch (error) {
      logger.warn({ err: error, host: smtp.host }, 'Sending failed')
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
