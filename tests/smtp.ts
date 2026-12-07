import { SMTPServer } from 'smtp-server'
import type { AddressInfo } from 'node:net'
import emitter from '@adonisjs/core/services/emitter'
import { Mailer } from '@adonisjs/mail'
import { SMTPTransport } from '@adonisjs/mail/transports/smtp'

/** A message received by the local SMTP server. */
export type CapturedMail = { from: string; to: string[]; raw: string }

/** Decodes a quoted-printable MIME body (soft line breaks and =XX escapes). */
export function decodeQuotedPrintable(body: string) {
  return body
    .replace(/=\r?\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/**
 * Starts a real SMTP server on a random local port that accepts and records
 * every message. Mail sent through `mailer` goes over a real SMTP connection
 * (nodemailer), unlike mail.fake(), which skips the transport entirely.
 */
export async function startSmtpServer() {
  const received: CapturedMail[] = []

  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ['STARTTLS'],
    logger: false,
    onData(stream, session, callback) {
      let raw = ''
      stream.on('data', (chunk) => (raw += chunk.toString()))
      stream.on('end', () => {
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
          to: session.envelope.rcptTo.map((r) => r.address),
          raw,
        })
        callback()
      })
    },
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.server.address() as AddressInfo

  const mailer = new Mailer(
    'test-smtp',
    new SMTPTransport({ host: '127.0.0.1', port, secure: false, ignoreTLS: true }),
    emitter,
    { from: { address: 'no-reply@example.com', name: 'Chatter' } }
  )

  return {
    port,
    mailer,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}
