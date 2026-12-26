/**
 * What an app has its mail engine do, in terms that survive being passed as
 * JSON: between Swift and JavaScript on the iPhone, between processes in the
 * desktop app.
 */
import type { MailPublicKey } from '../../e2ee/mail.js'
import { fromB64, randomBytes, toB64 } from '../../e2ee/bytes.js'
import type { Address } from '../addresses.js'
import type { Chatter } from './courier_api.js'
import { type Endpoint, type Host, type Login, fromBase64, mailProblem, ascii } from './host.js'
import { ImapClient } from './imap.js'
import { SendUnknownError, checkSmtp, sendMail } from './smtp.js'
import { type SyncOutcome, syncMailbox } from './sync.js'
import { writeMessage } from './write_message.js'

/** How a device signs in to a mailbox. Never leaves the device. */
export type MailboxAccess = {
  incoming: Endpoint
  outgoing: Endpoint
  login: Login
  /** For the outgoing server, if it's another. */
  outgoingLogin?: Login
}

export type OutgoingDraft = {
  from: Address
  to: Address[]
  cc: Address[]
  bcc: Address[]
  subject: string
  text: string
  html: string
  inReplyTo: string | null
  references: string | null
  /** `content` in base64. */
  files: { filename: string; contentType: string; contentId: string | null; content: string }[]
}

export type MailJob =
  /** Whether it can sign in to both servers. */
  | { kind: 'check'; access: MailboxAccess }
  | {
      kind: 'sync'
      accountId: number
      access: MailboxAccess
      publicKey: MailPublicKey
      hashKey: string
      /** Stop by then (ms since 1970). */
      until?: number
      older?: boolean
    }
  | {
      kind: 'send'
      access: MailboxAccess
      draft: OutgoingDraft
      /** The mailbox's Sent folder, if it's known. */
      sentFolder: string | null
    }

export type Sent = {
  /** With its angle brackets. */
  messageId: string
  /** ISO 8601. */
  date: string
  /** Where the copy on the mail server is, if there's one and it said. */
  uid: number | null
}

export type JobResults = {
  check: { problem: string | null }
  sync: SyncOutcome
  /** `unknown`: it may have gone, so sending it again could send it twice. */
  send: { sent: Sent } | { problem: string; unknown: boolean }
}

/** Gmail and Microsoft 365 file what's sent through them themselves (MailAccount.keepsSentCopy). */
const KEEPS_COPY = /(^|\.)(gmail|googlemail|office365|outlook)\.com$/i

export async function runMailJob<J extends MailJob>(
  host: Host,
  chatter: Chatter,
  job: J
): Promise<JobResults[J['kind']]> {
  const run = async (): Promise<JobResults[MailJob['kind']]> => {
    if (job.kind === 'check') return check(host, job.access)
    if (job.kind === 'send') return send(host, job.access, job.draft, job.sentFolder)
    const { accountId, access, publicKey, hashKey, until, older } = job
    return syncMailbox(
      host,
      chatter,
      { publicKey, hashKey: fromB64(hashKey) },
      { accountId, incoming: access.incoming, login: access.login },
      { until, older }
    )
  }
  return (await run()) as JobResults[J['kind']]
}

async function check(host: Host, access: MailboxAccess) {
  try {
    const client = await ImapClient.open(host, access.incoming, access.login)
    await client.logout()
  } catch (error) {
    return { problem: mailProblem(error, 'incoming') }
  }
  try {
    await checkSmtp(host, access.outgoing, access.outgoingLogin ?? access.login)
  } catch (error) {
    return { problem: mailProblem(error, 'outgoing') }
  }
  return { problem: null }
}

async function send(
  host: Host,
  access: MailboxAccess,
  draft: OutgoingDraft,
  sentFolder: string | null
): Promise<JobResults['send']> {
  const domain = draft.from.address.split('@')[1] || 'chatter.invalid'
  const messageId = `<${toB64(randomBytes(18))}@${domain}>`
  const date = new Date()
  const raw = writeMessage(
    {
      ...draft,
      replyTo: [],
      messageId,
      date,
      files: draft.files.map((file) => ({ ...file, content: fromBase64(ascii(file.content)) })),
    },
    () => toB64(randomBytes(18))
  )
  const to = new Map(
    [...draft.to, ...draft.cc, ...draft.bcc].map((one) => [one.address.toLowerCase(), one.address])
  )
  try {
    const envelope = { from: draft.from.address, to: [...to.values()] }
    await sendMail(host, access.outgoing, access.outgoingLogin ?? access.login, envelope, raw)
  } catch (error) {
    const unknown = error instanceof SendUnknownError
    return { problem: mailProblem(error, 'outgoing'), unknown }
  }
  // It has gone, whatever happens to the copy.
  const files = sentFolder && !KEEPS_COPY.test(access.incoming.host)
  const uid = files ? await keepCopy(host, access, sentFolder, raw).catch(() => null) : null
  return { sent: { messageId, date: date.toISOString(), uid } }
}

async function keepCopy(host: Host, access: MailboxAccess, folder: string, raw: Uint8Array) {
  const client = await ImapClient.open(host, access.incoming, access.login)
  try {
    return await client.append(folder, raw, ['\\Seen'])
  } finally {
    await client.logout()
  }
}
