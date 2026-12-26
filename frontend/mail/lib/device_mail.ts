/**
 * Mailboxes this device fetches and sends from itself, so the Chatter server
 * only ever keeps what it can't read.
 *
 * The app's own code does it, not this page (on the iPhone,
 * mobile/ios/App/App/MailEngine.swift): it keeps each mailbox's sign-in, which
 * the page can't get back, talks to the mail servers, and goes on fetching
 * while the app is closed. The page says when to look, hands over what to send,
 * and shows what came. On the website the page does what it can itself, while
 * it's open (lib/website_mail.ts), and shows what the others brought in.
 */
import { computed, reactive } from 'vue'
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { MailPublicKey } from '@shared/e2ee/mail'
import { toB64 } from '@shared/e2ee/bytes'
import type { JobResults, MailboxAccess, OutgoingDraft } from '@shared/mail/device/jobs'
import type { Vacation } from '@shared/mail/device/vacation'
import { appState as app } from '~/lib/app_state'
import { desktop } from '~/lib/desktop'
import { deviceMailboxes, mailKeys } from '~/mail/lib/encryption_state'
import { api } from '~/mail/lib/http'
import { setWebsiteApps, websiteEngine, type WebsiteApps } from '~/mail/lib/website_mail'

export type OAuthProvider = 'google' | 'microsoft'

export type Engine = {
  /** Whose mailboxes it has, which, and which providers it can sign in to. */
  status(): Promise<{
    account: number | null
    mailboxes: number[]
    providers: OAuthProvider[]
    /** The website: whether it can sign in to other providers. The apps always can. */
    passwords?: boolean
    /** Whether it has its key for the Chatter server (the desktop app; the iPhone's is lib/ready_mail.ts's). */
    hasKey?: boolean
  }>
  /** What it seals mail with. It can't open any with these. */
  useKeys(options: {
    account: number
    publicKey?: string
    hashKey?: string
    key?: string
  }): Promise<void>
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
  }): Promise<{
    ticket: string | null
    address: string | null
    problem: string | null
  }>
  /** Keeps a sign-in for a mailbox. */
  keep(options: { ticket: string; account: number; mailbox: number }): Promise<void>
  forget(options: { mailbox?: number }): Promise<void>
  /** Reads the provider's own vacation reply, or with `set` (JSON) changes it. Answers with JSON. */
  vacation(options: { mailbox: number; set?: string }): Promise<{ result: string }>
  /** Answers with JSON (JobResults). */
  sync(options: { mailbox: number; older: boolean }): Promise<{ result: string }>
  /**
   * Mail that waits to go, for the engine to send in `in` milliseconds, also
   * if no window shows by then. It keeps it in memory only. The Chatter server
   * says at each attempt whether this device may (shared/mail/device/outbox.ts).
   */
  hold(options: {
    message: number
    salt: string
    mailbox: number
    in: number
    draft: string
    sentFolder: string | null
  }): Promise<void>
  letGo(options: { message: number }): Promise<void>
  held(): Promise<{ messages: { message: number; salt: string; problem: string | null }[] }>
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

/** Whether this device can sign in to a provider's mailboxes itself. */
export const canSignInHere = (provider: 'imap' | 'google' | 'microsoft' | 'proton') =>
  provider === 'imap'
    ? fetchesMail || state.passwords
    : provider !== 'proton' && state.providers.includes(provider)

const state = reactive<{ mailboxes: number[]; providers: OAuthProvider[]; passwords: boolean }>({
  mailboxes: [],
  providers: [],
  passwords: false,
})

/** Mailboxes signed in to on this device. */
export const signedInHere = (id: number) => state.mailboxes.includes(id)
export const deviceProviders = computed(() => state.providers)
/** Whether it can sign in to any other provider, with its servers and a password. */
export const takesPasswords = computed(() => canSignInHere('imap'))

/** Looks at what this device is signed in to. Another person's sign-ins aren't theirs: they go. */
export async function loadDeviceMailboxes(website?: WebsiteApps) {
  if (onWebsite) await setWebsiteApps(website)
  const user = app.user?.id
  if (!engine || !user) return
  const { account, mailboxes, providers, passwords = false } = await engine.status()
  if (account !== null && account !== user) await engine.forget({})
  Object.assign(state, { mailboxes: account === user ? mailboxes : [], providers, passwords })
  await giveKeys()
  if (state.mailboxes.length) await keepKey().catch(() => undefined)
}

let given: string | null = null

/** Gives the engine what it seals with, once this device's keys are unlocked. */
export async function giveKeys(always = false) {
  const user = app.user?.id
  const keys = mailKeys.value
  if (!engine || !user || !keys || given === keys.id) return
  if (!always && !state.mailboxes.length) return
  const publicKey: MailPublicKey = keys.public
  await engine.useKeys({
    account: user,
    publicKey: JSON.stringify(publicKey),
    hashKey: toB64(keys.hashKey),
  })
  given = keys.id
}

/** When the Chatter server last heard that this app still fetches (its key ends 90 days after). */
let keptAt = 0

/**
 * The key this device brings mail in with, so it can while no window is open.
 * Asked for once, then kept daily.
 */
async function keepKey() {
  const user = app.user?.id
  // The page asks for its own when it needs one.
  if (!engine || !user || onWebsite) return
  if (!desktop) {
    const { keepMailReady } = await import('~/mail/lib/ready_mail')
    return keepMailReady(true)
  }
  if (Date.now() - keptAt < 24 * 60 * 60_000) return
  const { account, hasKey } = await engine.status()
  const { allowed, key } = await api.post<{ allowed: boolean; key: string | null }>(
    '/api/mail/device',
    { renew: account === user && Boolean(hasKey) }
  )
  if (app.user?.id !== user) return
  if (key) await engine.useKeys({ account: user, key })
  if (!allowed) throw new Error('Sign in to Chatter with “Keep me signed in” to fetch mail here.')
  keptAt = Date.now()
}

/** When this device last signed in to a mailbox. */
let connectedAt = 0

/** Null if the person closed the provider's page. Throws what's wrong. */
async function signIn(
  how: { access: MailboxAccess } | { provider: OAuthProvider; address?: string; vacation?: boolean }
) {
  const { ticket, address, problem } = await engine!.signIn(
    'access' in how ? { access: JSON.stringify(how.access) } : how
  )
  if (problem) throw new Error(problem.charAt(0).toUpperCase() + problem.slice(1))
  return ticket ? { ticket, address } : null
}

/**
 * Signs in to a mailbox on this device. `mailbox` makes its place on the
 * Chatter server (or says which one it is), once the sign-in worked.
 */
export async function connectHere(
  how: { access: MailboxAccess } | { provider: OAuthProvider; address?: string },
  mailbox: (address: string | null) => Promise<number>
): Promise<number | null> {
  const user = app.user!.id
  // The website keeps a password encrypted, so it needs the keys for that.
  if (onWebsite) await giveKeys(true)
  const signedIn = await signIn(how)
  if (!signedIn) return null
  const id = await mailbox(signedIn.address)
  await engine!.keep({ ticket: signedIn.ticket, account: user, mailbox: id })
  connectedAt = Date.now()
  given = null
  await loadDeviceMailboxes()
  await keepKey()
  return id
}

export async function disconnectHere(id: number) {
  if (!engine || !signedInHere(id)) return
  await engine.forget({ mailbox: id })
  state.mailboxes = state.mailboxes.filter((one) => one !== id)
}

/** Lets go of sign-ins to any other mailbox than these. */
export async function keepOnlyDevices(mailboxes: ReadonlySet<number>) {
  // What the server said may be from just before one was added here.
  if (Date.now() - connectedAt < 60_000) return
  for (const id of state.mailboxes) {
    if (!mailboxes.has(id)) await disconnectHere(id).catch(() => undefined)
  }
}

/** Signing out: no sign-in stays. */
export async function forgetDeviceMailboxes() {
  Object.assign(state, { mailboxes: [] })
  given = null
  keptAt = 0
  await engine?.forget({}).catch(() => undefined)
}

/** Brings mail in from one mailbox. */
export async function syncHere(id: number, older = true) {
  await giveKeys()
  const { result } = await engine!.sync({ mailbox: id, older })
  return JSON.parse(result) as JobResults['sync']
}

/** From every mailbox this device has. Problems with one don't stop the others. */
export async function syncAllHere() {
  const outcomes = await Promise.all(
    // Not one that's Always on for a while (a vacation reply): the server has it.
    state.mailboxes
      .filter((id) => deviceMailboxes.value.has(id))
      .map((id) => syncHere(id).catch((error: Error) => ({ fetched: 0, problem: error.message })))
  )
  return {
    fetched: outcomes.reduce((sum, { fetched }) => sum + fetched, 0),
    error:
      outcomes
        .map(({ problem }) => problem)
        .filter(Boolean)
        .join('; ') || null,
  }
}

/** The vacation reply that Gmail or Microsoft sends for a mailbox signed in to here. */
export async function vacationHere(id: number, set?: Vacation) {
  const { result } = await engine!.vacation({
    mailbox: id,
    ...(set && { set: JSON.stringify(set) }),
  })
  return JSON.parse(result) as JobResults['vacation']
}

/** Whether this device can sign in with these servers and this password. Throws what's wrong. */
export async function tryAccess(access: MailboxAccess) {
  if (engine) await signIn({ access })
}

/** Signs in once more, to be allowed to change it. False if the person closed the page. */
export async function allowVacationHere(id: number, provider: OAuthProvider, address: string) {
  const signedIn = await signIn({ provider, address, vacation: true })
  if (!signedIn) return false
  if (signedIn.address && signedIn.address.toLowerCase() !== address.toLowerCase()) {
    throw new Error(`That’s ${signedIn.address}. Sign in as ${address}.`)
  }
  await engine!.keep({ ticket: signedIn.ticket, account: app.user!.id, mailbox: id })
  return true
}

/** Hands over mail to send, in `after` milliseconds. */
export async function holdHere(
  message: { id: number; salt: string; mailbox: number },
  draft: OutgoingDraft,
  after: number,
  sentFolder: string | null
) {
  const { id, salt, mailbox } = message
  await engine!.hold({
    message: id,
    salt,
    mailbox,
    in: after,
    draft: JSON.stringify(draft),
    sentFolder,
  })
}

/** What the engine has to send, and why something hasn't gone yet. */
export async function heldHere() {
  if (!engine) return []
  const { messages } = await engine.held()
  return messages
}

/** Called back, or changed: not from here. */
export async function letGoHere(id: number) {
  await engine?.letGo({ message: id }).catch(() => undefined)
}
