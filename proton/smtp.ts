/**
 * The bridge's SMTP server: a mail app logs in with the account's bridge
 * password and hands over a message, which goes out through Proton
 * (send.ts). Built on smtp-server (nodemailer's).
 */
import type tls from 'node:tls'
import { SMTPServer } from 'smtp-server'
import type { ProtonAccount } from './account.js'
import { SendError, sendRaw } from './send.js'
import type { Authenticate } from './imap_server.js'

export type SmtpServerOptions = {
  authenticate: Authenticate
  account: (id: string) => ProtonAccount | undefined
  /** Implicit TLS (port 465 style). */
  tls?: tls.SecureContextOptions
  /** Offered as STARTTLS on a plain socket. */
  startTls?: tls.SecureContextOptions
  /** Logins without TLS: only on a loopback address. */
  allowInsecureAuth?: boolean
  maxSize?: number
  log?: (message: string, error?: unknown) => void
}

const MAX_SIZE = 50 * 1024 * 1024

export class BridgeSmtpServer {
  private readonly server: SMTPServer

  constructor(options: SmtpServerOptions) {
    const tlsOptions = options.tls ?? options.startTls
    this.server = new SMTPServer({
      secure: Boolean(options.tls),
      ...(tlsOptions ? { key: tlsOptions.key, cert: tlsOptions.cert } : {}),
      disabledCommands: tlsOptions ? [] : ['STARTTLS'],
      authMethods: ['PLAIN', 'LOGIN'],
      authOptional: false,
      allowInsecureAuth: Boolean(options.allowInsecureAuth),
      size: options.maxSize ?? MAX_SIZE,
      banner: 'Chatter Proton Bridge',
      logger: false,
      onAuth(auth, _session, callback) {
        options
          .authenticate(auth.username ?? '', auth.password ?? '')
          .then((account) =>
            account
              ? callback(null, { user: account.id })
              : callback(Object.assign(new Error('Invalid credentials'), { responseCode: 535 }))
          )
          .catch((error: Error) => callback(error))
      },
      onData(stream, session, callback) {
        const chunks: Buffer[] = []
        stream.on('data', (chunk: Buffer) => chunks.push(chunk))
        stream.on('end', () => {
          const account = options.account(String(session.user))
          if (!account)
            return callback(Object.assign(new Error('Not logged in'), { responseCode: 530 }))
          if ((stream as unknown as { sizeExceeded?: boolean }).sizeExceeded) {
            return callback(Object.assign(new Error('Message too large'), { responseCode: 552 }))
          }
          const envelope = {
            from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '',
            to: session.envelope.rcptTo.map((r) => r.address),
          }
          sendRaw(account, envelope, Buffer.concat(chunks))
            .then(() => callback())
            .catch((error: unknown) => {
              options.log?.('Sending through Proton failed', error)
              const code = error instanceof SendError ? error.code : 451
              const message = error instanceof Error ? error.message : 'Sending failed'
              callback(Object.assign(new Error(message), { responseCode: code }))
            })
        })
      },
    })
    this.server.on('error', (error) => options.log?.('SMTP server error', error))
  }

  listen(port: number, host: string) {
    return new Promise<number>((resolve, reject) => {
      this.server.server.once('error', reject)
      this.server.listen(port, host, () => {
        const address = this.server.server.address()
        resolve(typeof address === 'object' && address ? address.port : port)
      })
    })
  }

  close() {
    return new Promise<void>((resolve) => this.server.close(() => resolve()))
  }
}
