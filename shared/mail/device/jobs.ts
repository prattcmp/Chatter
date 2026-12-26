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
  vacationToken,
} from './oauth.js'
import { type Attempt, type Report, type Waiting, attempt, tell } from './outbox.js'
import { checkSmtp, openSmtp } from './smtp.js'
import { type SyncOutcome, syncMailbox } from './sync.js'
import { NotAllowedError, type Vacation, readVacation, writeVacation } from './vacation.js'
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
  /** With its angle brackets. Made once, before the first attempt. */
  messageId: string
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
  | {
      kind: 'startSignIn'
      provider: OAuthProvider
      redirect: string
      address?: string
      /** Asks to change the person's vacation reply, too. */
      vacation?: boolean
    }
  /** It came back, to `callback`: what to keep. */
  | {
      kind: 'finishSignIn'
      provider: OAuthProvider
      redirect: string
      start: SignInStart
      callback: string
      vacation?: boolean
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
  /** One attempt at sending a message that waits for it (outbox.ts). */
  | {
      kind: 'send'
      access: MailboxAccess
      message: Waiting
      draft: OutgoingDraft
      /** The mailbox's Sent folder, if it's known. */
      sentFolder: string | null
    }
  /** The mailbox's vacation reply, at Gmail or Microsoft: what it is, or `set` it. */
  | { kind: 'vacation'; access: MailboxAccess; set?: Vacation }
  /** Says how an earlier attempt went, if the Chatter server couldn't be told then. */
  | { kind: 'report'; id: number; report: Report }

export type JobResults = {
  startSignIn: SignInStart
  /** Null: the person said no. */
  finishSignIn: { access: MailboxAccess; address: string } | null
  check: { problem: string | null }
  sync: SyncOutcome
  send: Attempt
  report: Attempt
  /** Not `allowed`: the person has to sign in once more, saying yes to it. */
  vacation: { vacation: Vacation | null; allowed: boolean; problem: string | null }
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
  if (job.kind === 'report') {
    const result = await tell(chatter, job.id, job.report)
    return { result: result as JobResults[J['kind']], refreshToken: null }
  }
  if (job.kind === 'vacation') {
    const { refreshToken, ...result } = await vacation(host, apps, job)
    return { result: result as JobResults[J['kind']], refreshToken }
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
    result =
      job.kind === 'send'
        ? { state: 'waiting', problem }
        : { fetched: 0, busy: false, more: false, problem }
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
  if (job.kind === 'startSignIn')
    return startSignIn(provider, app, redirect, job.address, job.vacation)
  const { start, callback, vacation: also } = job
  const login = await finishSignIn(host, provider, app, redirect, start, callback, also)
  return login && { access: { incoming: imap, outgoing: smtp, login }, address: login.user }
}

async function withAccess(
  host: Host,
  chatter: Chatter,
  job: Extract<MailJob, { kind: 'check' | 'sync' | 'send' }>,
  access: Open
) {
  if (job.kind === 'check') return check(host, access)
  if (job.kind === 'send') return attempt(chatter, job.message, () => ready(host, access, job))
  const { accountId, publicKey, hashKey, until, older } = job
  return syncMailbox(
    host,
    chatter,
    { publicKey, hashKey: fromB64(hashKey) },
    { accountId, incoming: access.incoming, login: access.login },
    { until, older }
  )
}

async function vacation(
  host: Host,
  apps: OAuthApps,
  { access, set }: Extract<MailJob, { kind: 'vacation' }>
) {
  const answer = { vacation: null, allowed: true, problem: null, refreshToken: null }
  const { login } = access
  if (!('refreshToken' in login)) throw new Error('This mailbox has no vacation reply of its own.')
  if (!login.vacation) return { ...answer, allowed: false }
  let refreshToken: string | null = null
  try {
    const { provider } = login
    const fresh = await vacationToken(host, apps, login)
    refreshToken = fresh.refreshToken
    if (set) await writeVacation(host, provider, fresh.token, set)
    const now = await readVacation(host, provider, fresh.token)
    return { ...answer, vacation: now, refreshToken }
  } catch (error) {
    if (error instanceof NotAllowedError) return { ...answer, allowed: false, refreshToken }
    if (!(error instanceof MailServerError)) throw error
    return { ...answer, problem: mailProblem(error, 'outgoing'), refreshToken }
  }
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

/** Signed in at the outgoing server, with the message written out. */
async function ready(
  host: Host,
  access: Open,
  { draft, sentFolder }: Extract<MailJob, { kind: 'send' }>
) {
  const session = await openSmtp(host, access.outgoing, access.outgoingLogin ?? access.login)
  return {
    close: () => session.close(),
    send: async (last: () => void) => {
      const date = new Date()
      const raw = writeMessage(
        {
          ...draft,
          replyTo: [],
          date,
          files: draft.files.map((file) => ({ ...file, content: fromBase64(ascii(file.content)) })),
        },
        () => toB64(randomBytes(18))
      )
      const to = new Map(
        [...draft.to, ...draft.cc, ...draft.bcc].map(({ address }) => [
          address.toLowerCase(),
          address,
        ])
      )
      await session.send({ from: draft.from.address, to: [...to.values()] }, raw, last)
      const files = sentFolder && !KEEPS_COPY.test(access.incoming.host)
      const copy = async () => (files ? keepCopy(host, access, sentFolder, raw) : undefined)
      return { date, keepCopy: copy }
    },
  }
}

async function keepCopy(host: Host, access: Open, folder: string, raw: Uint8Array) {
  const client = await ImapClient.open(host, access.incoming, access.login)
  try {
    await client.append(folder, raw, ['\\Seen'])
  } finally {
    await client.logout()
  }
}
