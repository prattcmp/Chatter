/**
 * Private mailboxes: this device fetches and sends from them itself.
 *
 * The app's own code does it, not this page (desktop/src/device_mail.ts, and
 * on the iPhone mobile/ios/App/App/MailEngine.swift): it keeps each mailbox's
 * sign-in, which the page can't get back, talks to the mail servers, and goes
 * on while the app is closed. What it brings in goes to the person's vault,
 * and this page shows it from there (lib/private_mail.ts). On the website the
 * page does what it can itself, while it's open (lib/website_mail.ts).
 */
import { computed, reactive, watch } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { JobResults, MailboxAccess } from '@shared/mail/device/jobs'
import type { Vacation } from '@shared/mail/device/vacation'
import { nextDue } from '@shared/mail/private/outbox'
import type { MailboxRecord } from '@shared/mail/private/records'
import { keysToText } from '@shared/mail/vault/seal'
import { appState as app } from '~/lib/app_state'
import { desktop } from '~/lib/desktop'
import { api } from '~/mail/lib/http'
import {
  around,
  flushPrivateMail,
  privateMail,
  startPrivateMail,
  syncPrivateMail,
} from '~/mail/lib/private_mail'
import { setWebsiteApps, websiteEngine, type WebsiteApps } from '~/mail/lib/website_mail'

export type OAuthProvider = 'google' | 'microsoft'

/** `mailbox`: its name in the vault, the same on every device. */
export type Engine = {
  /** Whose mailboxes it has, which, and which providers it can sign in to. */
  status(): Promise<{
    account: number | null
    mailboxes: string[]
    providers: OAuthProvider[]
    /** The website: whether it can sign in to other providers. The apps always can. */
    passwords?: boolean
  }>
  /** What opens the vault (MailVaultKeysText as JSON), and nothing else of the person's. */
  useKeys(options: { account: number; vault: string }): Promise<void>
  /**
   * Signs in: with these servers and this password, or on the provider's own
   * page. The ticket stands for the sign-in until `keep`. Neither ticket nor
   * problem: the person closed the page.
   */
  signIn(options: {
    access?: string
    provider?: OAuthProvider
    address?: string
    /** Asks to change the person's vacation reply at the provider, too. */
    vacation?: boolean
    /**
     * The website, if it can't open a window: what to finish once the whole
     * tab is back from the provider (Resume, as JSON). Without, it says the
     * window was blocked. The apps never need it.
     */
    resume?: string
  }): Promise<{
    ticket: string | null
    address: string | null
    problem: string | null
  }>
  /** Keeps a sign-in for a mailbox. */
  keep(options: { ticket: string; account: number; mailbox: string }): Promise<void>
  /** One mailbox's sign-in, or everything. */
  forget(options: { mailbox?: string }): Promise<void>
  /** Reads the provider's own vacation reply, or with `set` (JSON) changes it. Answers with JSON. */
  vacation(options: { mailbox: string; set?: string }): Promise<{ result: string }>
  /**
   * Sends what's due, and unless `onlySend` fetches too. `inbox`: only from
   * there and the list that's `open`, and a longer turn that's going on makes way
   * for it (an older app takes no notice, and fetches from everywhere). Answers
   * with JSON (JobResults).
   */
  turn(options: {
    mailbox: string
    older: boolean
    inbox: boolean
    open?: string
    onlySend: boolean
  }): Promise<{ result: string }>
  /** Something waits to go, in `in` milliseconds, also if no window shows by then. Null: nothing. */
  due(options: { mailbox: string; in: number | null }): Promise<void>
}

const inApp: Engine | null =
  desktop?.deviceMail ??
  (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('MailEngine')
    ? registerPlugin<Engine>('MailEngine')
    : null)

/** An older app has none: its page has another address than the website's. */
const onWebsite = !inApp && !desktop && !Capacitor.isNativePlatform()

/** This device's: the app's own, or on the website the page's. */
const engine: Engine | null = inApp ?? (onWebsite ? websiteEngine : null)

/** Whether this is an app, which can fetch and send for any mailbox itself. */
export const fetchesMail = inApp !== null

const state = reactive({
  mailboxes: [] as string[],
  providers: [] as OAuthProvider[],
  passwords: false,
  /** Why a mailbox couldn't be fetched the last time, by name. */
  problems: {} as Record<string, string | null>,
})

/** Whether this device can sign in to a provider's mailboxes itself. */
export const canSignInHere = (provider: 'imap' | 'google' | 'microsoft' | 'yahoo' | 'proton') =>
  // Yahoo's own page takes only apps it approved: devices have an app password.
  provider === 'imap' || provider === 'yahoo'
    ? fetchesMail || state.passwords
    : provider !== 'proton' && state.providers.includes(provider)

/** The Email tab knows a mailbox by its number, the vault and the engine by its name. */
const nameOf = (id: number) => privateMail.here?.mail.shown.mailboxCalled(id) ?? null

/** Whether this device is signed in to a Private mailbox. */
export const signedInHere = (id: number) => state.mailboxes.includes(nameOf(id) ?? '')
export const problemHere = (id: number) => state.problems[nameOf(id) ?? ''] ?? null
export const deviceProviders = computed(() => state.providers)
/** Whether it can sign in to any other provider, with its servers and a password. */
export const takesPasswords = computed(() => canSignInHere('imap'))

/* --------------------------- What this device has -------------------------- */

/** Looks at what this device is signed in to. Another person's sign-ins aren't theirs: they go. */
export async function loadDeviceMailboxes(website?: WebsiteApps) {
  if (onWebsite) await setWebsiteApps(website)
  const user = app.user?.id
  if (!engine || !user) return
  const { account, mailboxes, providers, passwords = false } = await engine.status()
  if (account !== null && account !== user) await engine.forget({})
  Object.assign(state, { mailboxes: account === user ? mailboxes : [], providers, passwords })
  await settle()
}

/** Once the vault is open: the engine gets what opens it, and lets go of mailboxes that are gone. */
async function settle() {
  const { here } = privateMail
  if (!engine || !here || !state.mailboxes.length) return
  await engine.useKeys({ account: here.account, vault: JSON.stringify(keysToText(here.keys)) })
  for (const name of [...state.mailboxes]) {
    if (!here.vault.get<MailboxRecord>(name)) await disconnect(name).catch(() => undefined)
  }
  watchDue()
  void keepWaking()
}
// Another device may have removed one, or it was opened just now.
watch(
  () => privateMail.here,
  () => void settle().catch(() => undefined)
)

async function disconnect(name: string) {
  await engine?.forget({ mailbox: name })
  state.mailboxes = state.mailboxes.filter((one) => one !== name)
}

export async function disconnectHere(id: number) {
  const name = nameOf(id)
  if (name && state.mailboxes.includes(name)) await disconnect(name)
}

/** Signing out: no sign-in stays. */
export async function forgetDeviceMailboxes() {
  Object.assign(state, { mailboxes: [], problems: {} })
  await engine?.forget({}).catch(() => undefined)
}

/** The iPhone asks the server to wake it now and then: it looks for new mail then. */
async function keepWaking() {
  if (!Capacitor.isNativePlatform()) return
  const { keepMailReady } = await import('~/mail/lib/ready_mail')
  await keepMailReady({ own: state.mailboxes.length > 0 })
}

/* -------------------------------- Signing in ------------------------------- */

export type SignIn =
  | { access: MailboxAccess }
  | { provider: OAuthProvider; address?: string; vacation?: boolean }
  /** Signed in already: the website, back from the provider's page (lib/sign_in_return.ts). */
  | SignedIn

export type SignedIn = { provider: OAuthProvider; ticket: string; address: string | null }

/**
 * What a sign-in was for, to be finished after the website's tab went to the
 * provider's page and came back (lib/sign_in_return.ts). Only what can be done
 * again from scratch: making a mailbox Private moves drafts, and asks for a window.
 */
export type Resume =
  | { kind: 'add'; form: Record<string, unknown> }
  | { kind: 'again'; account: { id: number; emailAddress: string | null } }
  | { kind: 'vacation'; id: number; address: string }

/** Null if the person closed the provider's page. Throws what's wrong. */
async function signIn(how: SignIn, resume?: Resume) {
  if ('ticket' in how) return { ticket: how.ticket, address: how.address }
  const { ticket, address, problem } = await engine!.signIn(
    'access' in how
      ? { access: JSON.stringify(how.access) }
      : { ...how, ...(resume && { resume: JSON.stringify(resume) }) }
  )
  if (problem) throw new Error(sentence(problem))
  return ticket ? { ticket, address } : null
}

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * Signs in to a mailbox on this device. `mailbox` gives it its place in the
 * vault (or says which one it is), once the sign-in worked.
 */
export async function connectHere(
  how: SignIn,
  mailbox: (address: string | null) => number | Promise<number>,
  resume?: Resume
): Promise<number | null> {
  if (!engine) throw new Error('Update Chatter on this device to fetch mail here.')
  const signedIn = await signIn(how, resume)
  if (!signedIn) return null
  const here = await startPrivateMail()
  const id = await mailbox(signedIn.address)
  // The engine has its own copy of the vault: the mailbox has to be in it.
  await flushPrivateMail()
  const name = nameOf(id)!
  await engine.useKeys({ account: here.account, vault: JSON.stringify(keysToText(here.keys)) })
  await engine.keep({ ticket: signedIn.ticket, account: here.account, mailbox: name })
  delete state.problems[name]
  if (!state.mailboxes.includes(name)) state.mailboxes = [...state.mailboxes, name]
  void keepWaking()
  return id
}

/** Whether this device can sign in with these servers and this password. Throws what's wrong. */
export async function tryAccess(access: MailboxAccess) {
  if (engine) await signIn({ access })
}

/* --------------------------------- Fetching -------------------------------- */

async function takeTurn(
  name: string,
  options: { older?: boolean; inbox?: boolean; open?: string; onlySend?: boolean } = {}
) {
  const all = { older: false, inbox: false, onlySend: false, ...options }
  const { result } = await engine!.turn({ mailbox: name, ...all })
  const outcome = JSON.parse(result) as JobResults['turn']
  state.problems[name] = outcome.problem
  // What it did is in the vault.
  await syncPrivateMail()
  return outcome
}

/** Brings mail in from one mailbox. */
export const syncHere = (id: number) => takeTurn(nameOf(id)!, { older: true })

/** Mailboxes whose other folders and older mail are still to come. */
const behind = new Set<string>()

/**
 * From the Inbox of every mailbox this device has, and the list that's `open`
 * ("sent", or "folder-3" by its number in the vault). Problems with one don't stop
 * the others. `more`: `restHere` brings in the rest.
 */
export async function syncAllHere(open?: string) {
  if (!privateMail.here) return { fetched: 0, error: null, more: false }
  await flushPrivateMail().catch(() => undefined)
  const outcomes = await Promise.all(
    state.mailboxes.map(async (name) => {
      try {
        const outcome = await takeTurn(name, { older: true, inbox: true, open })
        if (outcome.more) behind.add(name)
        return outcome
      } catch (error) {
        const { message } = error as Error
        state.problems[name] = message
        return { fetched: 0, problem: message }
      }
    })
  )
  // Signed in to none of them here: what the others brought in.
  if (!outcomes.length) await syncPrivateMail()
  const problems = outcomes.flatMap(({ problem }) => problem ?? [])
  return {
    fetched: outcomes.reduce((sum, { fetched }) => sum + fetched, 0),
    error: [...new Set(problems)].join('; ') || null,
    more: behind.size > 0,
  }
}

const catchingUp = new Map<string, Promise<void>>()

/** The other folders and older mail of those mailboxes. One turn may be cut short, for the Inbox. */
export async function restHere() {
  const rest = (name: string) => {
    const now = catchingUp.get(name)
    if (now) return now
    const work = (async () => {
      while (behind.delete(name) && state.mailboxes.includes(name)) {
        const { more, problem } = await takeTurn(name, { older: true })
        if (more && !problem) behind.add(name)
      }
    })()
      // `problems` has it for the mail server's; the next check tries again.
      .catch(() => undefined)
      .finally(() => catchingUp.delete(name))
    catchingUp.set(name, work)
    return work
  }
  await Promise.all([...behind].map(rest))
}

/** Changes made here are made at the provider soon after, and what waits goes out. */
const CHANGE_AFTER_MS = 2500
let changing: ReturnType<typeof setTimeout> | undefined
around.changed = () => {
  watchDue()
  clearTimeout(changing)
  changing = setTimeout(() => {
    for (const name of state.mailboxes) void takeTurn(name).catch(() => undefined)
  }, CHANGE_AFTER_MS)
}

/* --------------------------------- Sending -------------------------------- */

let sending: ReturnType<typeof setTimeout> | undefined
const RETRY_MS = 30_000

/**
 * Tells the engine when each mailbox next has something to send, and has it
 * done then, so this page hears of it at once. The engine does it by itself if
 * this page is gone.
 */
export function watchDue() {
  clearTimeout(sending)
  const { here } = privateMail
  if (!engine || !here) return
  let first: number | null = null
  for (const name of state.mailboxes) {
    const at = nextDue(here.vault, name)
    void engine
      .due({ mailbox: name, in: at === null ? null : Math.max(0, at - Date.now()) })
      .catch(() => undefined)
    if (at !== null && (first === null || at < first)) first = at
  }
  if (first !== null)
    sending = setTimeout(sendDue, Math.min(Math.max(0, first - Date.now()), 2 ** 31 - 1))
}

async function sendDue() {
  const { here } = privateMail
  if (!here) return
  const due = state.mailboxes.filter(
    (name) => (nextDue(here.vault, name) ?? Infinity) <= Date.now()
  )
  const outcomes = await Promise.all(
    due.map((name) => takeTurn(name, { onlySend: true }).catch((error: Error) => error))
  )
  const stuck = outcomes.some(
    (one) => one instanceof Error || one.sent.some(({ state: how }) => how === 'waiting')
  )
  for (const one of outcomes) {
    if (one instanceof Error) lastProblem = one.message
    else lastProblem = one.sent.flatMap((a) => (a.state === 'waiting' ? (a.problem ?? []) : []))[0]
  }
  if (stuck) {
    clearTimeout(sending)
    sending = setTimeout(sendDue, RETRY_MS)
  } else watchDue()
}

let lastProblem: string | undefined
/** Why this device couldn't send what waits, the last time it tried. */
export const sendingProblem = () => lastProblem ?? null

/** Whether something goes within a minute, from this page. */
export function sendsSoon() {
  const { here } = privateMail
  if (!here || lastProblem) return false
  return state.mailboxes.some(
    (name) => (nextDue(here.vault, name) ?? Infinity) <= Date.now() + 60_000
  )
}

around.waits = ({ at, wake }) => {
  lastProblem = undefined
  watchDue()
  // So a phone is woken for it. All the server hears is a random ID and when.
  if (wake) {
    const body = { id: wake, at: new Date(at).toISOString() }
    void api.post('/api/mail/wakes', body).catch(() => undefined)
  }
}

/* -------------------------------- Vacations ------------------------------- */

/** The vacation reply that Gmail or Microsoft sends for a mailbox signed in to here. */
export async function vacationHere(id: number, set?: Vacation) {
  const { result } = await engine!.vacation({
    mailbox: nameOf(id)!,
    ...(set && { set: JSON.stringify(set) }),
  })
  return JSON.parse(result) as JobResults['vacation']
}

/**
 * Signs in once more, to be allowed to change it. False if the person closed
 * the page. `already`: the website, back from the provider's page.
 */
export async function allowVacationHere(
  id: number,
  provider: OAuthProvider,
  address: string,
  already?: SignedIn
) {
  const signedIn =
    already ??
    (await signIn({ provider, address, vacation: true }, { kind: 'vacation', id, address }))
  if (!signedIn) return false
  if (signedIn.address && signedIn.address.toLowerCase() !== address.toLowerCase()) {
    throw new Error(`That’s ${signedIn.address}. Sign in as ${address}.`)
  }
  await engine!.keep({ ticket: signedIn.ticket, account: app.user!.id, mailbox: nameOf(id)! })
  return true
}
