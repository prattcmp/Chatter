/**
 * What an app has its mail engine do, in terms that survive being passed as
 * JSON: between Swift and JavaScript on the iPhone, between processes in the
 * desktop app.
 */
import { randomBytes, toB64 } from '../../e2ee/bytes.js'
import { OAUTH_PROVIDERS, type DeviceOAuthProvider } from '../oauth_providers.js'
import { type Attempt, attempt, dueFrom, nextDue, outgoingOf } from '../private/outbox.js'
import type { FolderRecord, MessageRecord } from '../private/records.js'
import { inboxUnread } from '../private/unread.js'
import { isYahooServer } from '../yahoo.js'
import type { MailVaultKeysText } from '../vault/seal.js'
import type { MailVault } from '../vault/vault.js'
import { type Endpoint, type Host, type Login, MailServerError, mailProblem } from './host.js'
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
import { checkSmtp, openSmtp } from './smtp.js'
import { type SyncOutcome, hurry, syncMailbox } from './sync.js'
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

export type MailJob =
  /** The page to open to sign in to a provider, coming back to `redirect`. */
  | {
      kind: 'startSignIn'
      provider: DeviceOAuthProvider
      redirect: string
      address?: string
      /** Asks to change the person's vacation reply, too. */
      vacation?: boolean
    }
  /** It came back, to `callback`: what to keep. */
  | {
      kind: 'finishSignIn'
      provider: DeviceOAuthProvider
      redirect: string
      start: SignInStart
      callback: string
      vacation?: boolean
    }
  /** Whether it can sign in to both servers. */
  | { kind: 'check'; access: MailboxAccess }
  /**
   * A turn at a mailbox: sends what's due from it, makes the changes made in
   * Chatter, and brings in what's new.
   */
  | {
      kind: 'turn'
      /** The mailbox's name in the vault. */
      mailbox: string
      access: MailboxAccess
      vault: MailVaultKeysText
      /** Stop by then (ms since 1970). */
      until?: number
      older?: boolean
      /** Fetches from the Inbox alone, and the list that's `open`, as someone is waiting for it. */
      inbox?: boolean
      open?: string
      /** Nothing but sending. */
      onlySend?: boolean
    }
  /** Someone is waiting for this mailbox's Inbox: a longer turn at it stops as soon as it can. */
  | { kind: 'hurry'; mailbox: string }
  /** The mailbox's vacation reply, at Gmail or Microsoft: what it is, or `set` it. */
  | { kind: 'vacation'; access: MailboxAccess; set?: Vacation }

export type TurnOutcome = SyncOutcome & {
  /** Messages that went out, or didn't: what became of each attempt. */
  sent: Attempt[]
  /** When its next message is due (ms since 1970). */
  next: number | null
  /** Unread mail in the Inbox, all Private mailboxes together. Missing if the vault wasn't opened. */
  unread?: number
}

export type JobResults = {
  startSignIn: SignInStart
  /** Null: the person said no. */
  finishSignIn: { access: MailboxAccess; address: string } | null
  check: { problem: string | null }
  turn: TurnOutcome
  hurry: null
  /** Not `allowed`: the person has to sign in once more, saying yes to it. */
  vacation: { vacation: Vacation | null; allowed: boolean; problem: string | null }
}

/** This device's copy of the person's vault, opened once and then kept open. */
export type OpenVault = (keys: MailVaultKeysText) => Promise<MailVault>

/** Gmail and Microsoft 365 file what's sent through them themselves (MailAccount.keepsSentCopy). */
const KEEPS_COPY = /(^|\.)(gmail|googlemail|office365|outlook)\.com$/i

/**
 * Does a job. `apps`: how this app is registered with Google and Microsoft.
 * A new `refreshToken` takes the place of the one in the job's access.
 */
export async function runMailJob<J extends MailJob>(
  host: Host,
  openVault: OpenVault,
  apps: OAuthApps,
  job: J
): Promise<{ result: JobResults[J['kind']]; refreshToken: string | null }> {
  if (job.kind === 'hurry') {
    hurry(job.mailbox)
    return { result: null as JobResults[J['kind']], refreshToken: null }
  }
  if (job.kind === 'startSignIn' || job.kind === 'finishSignIn') {
    const result = await signIn(host, apps, job)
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
    result = await withAccess(host, openVault, job, { ...access, login })
  } catch (error) {
    // The provider's sign-in failed, before the mail server was asked anything.
    if (!(error instanceof MailServerError)) throw error
    const problem = mailProblem(error, 'incoming')
    result = { fetched: 0, more: false, problem, sent: [], next: null }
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
  openVault: OpenVault,
  job: Extract<MailJob, { kind: 'check' | 'turn' }>,
  access: Open
): Promise<JobResults['check'] | TurnOutcome> {
  if (job.kind === 'check') return check(host, access)
  const vault = await openVault(job.vault)
  await vault.sync()
  const sent: Attempt[] = []
  for (const name of dueFrom(vault, job.mailbox)) {
    sent.push(await attempt(vault, name, () => ready(host, access, vault, job.mailbox)))
  }
  const { mailbox: name, until, older, inbox, open, onlySend } = job
  const synced = onlySend
    ? { fetched: 0, more: false, problem: null }
    : await syncMailbox(
        host,
        vault,
        { name, incoming: access.incoming, login: access.login },
        { until, older, inbox, open }
      )
  return { ...synced, sent, next: nextDue(vault, job.mailbox), unread: inboxUnread(vault) }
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

/** Signed in at the outgoing server. */
async function ready(host: Host, access: Open, vault: MailVault, mailbox: string) {
  const session = await openSmtp(host, access.outgoing, access.outgoingLogin ?? access.login)
  return {
    close: () => session.close(),
    send: async (message: MessageRecord, last: () => void) => {
      const { bcc, ...draft } = await outgoingOf(vault, message)
      const date = new Date()
      const raw = writeMessage({ ...draft, date }, () => toB64(randomBytes(18)))
      const to = new Map(
        [...draft.to, ...draft.cc, ...bcc].map(({ address }) => [address.toLowerCase(), address])
      )
      await session.send({ from: draft.from.address, to: [...to.values()] }, raw, last)
      const folder = KEEPS_COPY.test(access.incoming.host) ? null : sentFolder(vault, mailbox)
      const copy = async () =>
        folder ? keepCopy(host, access, folder, raw, draft.messageId) : undefined
      return { date, keepCopy: copy }
    },
  }
}

/** How long Yahoo gets to file its own copy (MailDeliveryService.yahooCopyWaitMs). */
export const yahooFilesIt = { after: 3000 }

/**
 * Whether Yahoo filed its own copy: it seems to for some accounts and doesn't
 * say when, and a second one would show twice in every other mail app.
 */
async function filedAlready(client: ImapClient, folder: string, id: string) {
  const { uidNext, exists } = await client.openFolder(folder)
  if (!exists) return false
  const newest = await client.search(`UID ${Math.max(1, uidNext - 20)}:*`)
  const ids = await client.messageIds(newest)
  return [...ids.values()].includes(id)
}

/** Where the mailbox files what was sent, if a device has seen its folders. */
function sentFolder(vault: MailVault, mailbox: string) {
  for (const [, one] of vault.all<FolderRecord>('folder')) {
    if (one.mailbox === mailbox && one.folder === 'sent') return one.path
  }
  return null
}

async function keepCopy(host: Host, access: Open, folder: string, raw: Uint8Array, id: string) {
  const yahoo = isYahooServer(access.incoming.host)
  if (yahoo) await new Promise((resolve) => setTimeout(resolve, yahooFilesIt.after))
  const client = await ImapClient.open(host, access.incoming, access.login)
  try {
    if (yahoo && (await filedAlready(client, folder, id))) return
    await client.append(folder, raw, ['\\Seen'])
  } finally {
    await client.logout()
  }
}
