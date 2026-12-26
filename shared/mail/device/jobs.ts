/**
 * What an app has its mail engine do, in terms that survive being passed as
 * JSON: between Swift and JavaScript on the iPhone, between processes in the
 * desktop app.
 */
import type { MailPublicKey } from '../../e2ee/mail.js'
import { fromB64, randomBytes, toB64 } from '../../e2ee/bytes.js'
import type { Address } from '../addresses.js'
import { OAUTH_PROVIDERS, type OAuthProvider } from '../oauth_providers.js'
import type { Chatter } from './courier_api.js'
import {
  MailServerError,
  type Endpoint,
  type Host,
  type Login,
  fromBase64,
  mailProblem,
  ascii,
} from './host.js'
import { ImapClient } from './imap.js'
import {
  type OAuthApps,
  type OAuthLogin,
  type SignInStart,
  finishSignIn,
  freshLogin,
  startSignIn,
} from './oauth.js'
import { SendUnknownError, checkSmtp, sendMail } from './smtp.js'
import { type SyncOutcome, syncMailbox } from './sync.js'
import { writeMessage } from './write_message.js'

/** How a device signs in to a mailbox. Never leaves the device. */
export type MailboxAccess = {
  incoming: Endpoint
  outgoing: Endpoint
  login: Login | OAuthLogin
  /** For the outgoing server, if it's another. */
  outgoingLogin?: Login
}

/** Signed in to, for one job. */
type Open = MailboxAccess & { login: Login }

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
  /** The page to open to sign in to a provider, coming back to `redirect`. */
  | { kind: 'startSignIn'; provider: OAuthProvider; redirect: string; address?: string }
  /** It came back, to `callback`: what to keep. */
  | {
      kind: 'finishSignIn'
      provider: OAuthProvider
      redirect: string
      start: SignInStart
      callback: string
    }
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
  startSignIn: SignInStart
  /** Null: the person said no. */
  finishSignIn: { access: MailboxAccess; address: string } | null
  check: { problem: string | null }
  sync: SyncOutcome
  /** `unknown`: it may have gone, so sending it again could send it twice. */
  send: { sent: Sent } | { problem: string; unknown: boolean }
}

/** Gmail and Microsoft 365 file what's sent through them themselves (MailAccount.keepsSentCopy). */
const KEEPS_COPY = /(^|\.)(gmail|googlemail|office365|outlook)\.com$/i

/**
 * Does a job. `apps`: how this app is registered with Google and Microsoft.
 * A new `refreshToken` takes the place of the one in the job's access.
 */
export async function runMailJob<J extends MailJob>(
  host: Host,
  chatter: Chatter,
  apps: OAuthApps,
  job: J
): Promise<{ result: JobResults[J['kind']]; refreshToken: string | null }> {
  if (job.kind === 'startSignIn' || job.kind === 'finishSignIn') {
    const result = await signIn(host, apps, job)
    return { result: result as JobResults[J['kind']], refreshToken: null }
  }
  const { access } = job
  let refreshToken: string | null = null
  let result: JobResults[MailJob['kind']]
  try {
    let login = access.login
    if ('refreshToken' in login) ({ login, refreshToken } = await freshLogin(host, apps, login))
    result = await withAccess(host, chatter, job, { ...access, login })
  } catch (error) {
    // The provider's sign-in failed, before the mail server was asked anything.
    if (!(error instanceof MailServerError)) throw error
    const problem = mailProblem(error, job.kind === 'send' ? 'outgoing' : 'incoming')
    result = { fetched: 0, busy: false, more: false, unknown: false, problem }
  }
  return { result: result as JobResults[J['kind']], refreshToken }
}

async function signIn(
  host: Host,
  apps: OAuthApps,
  job: Extract<MailJob, { kind: 'startSignIn' | 'finishSignIn' }>
) {
  const { provider, redirect } = job
  const { label, imap, smtp } = OAUTH_PROVIDERS[provider]
  const app = apps[provider]
  if (!app) throw new Error(`This app can’t sign in to ${label}.`)
  if (job.kind === 'startSignIn') return startSignIn(provider, app, redirect, job.address)
  const login = await finishSignIn(host, provider, app, redirect, job.start, job.callback)
  return login && { access: { incoming: imap, outgoing: smtp, login }, address: login.user }
}

async function withAccess(
  host: Host,
  chatter: Chatter,
  job: Exclude<MailJob, { kind: 'startSignIn' | 'finishSignIn' }>,
  access: Open
) {
  if (job.kind === 'check') return check(host, access)
  if (job.kind === 'send') return send(host, access, job.draft, job.sentFolder)
  const { accountId, publicKey, hashKey, until, older } = job
  return syncMailbox(
    host,
    chatter,
    { publicKey, hashKey: fromB64(hashKey) },
    { accountId, incoming: access.incoming, login: access.login },
    { until, older }
  )
}

async function check(host: Host, access: Open) {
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
  access: Open,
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

async function keepCopy(host: Host, access: Open, folder: string, raw: Uint8Array) {
  const client = await ImapClient.open(host, access.incoming, access.login)
  try {
    return await client.append(folder, raw, ['\\Seen'])
  } finally {
    await client.logout()
  }
}
