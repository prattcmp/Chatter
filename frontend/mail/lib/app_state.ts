/**
 * What the Email tab needs to know before it shows: your mail accounts, and
 * whether rules can ask a local AI model (GET /api/mail/state). Who is
 * signed in comes from the app's own state (lib/app_state.ts).
 */
import type { WebsiteApps } from '~/mail/lib/website_mail'
import { computed, reactive, watch } from 'vue'
import { listOf } from '@shared/mail/folders'
import { appState as app } from '~/lib/app_state'
import { request } from '~/mail/lib/http'
import { localRequest } from '~/mail/lib/local_engine'
import { both, serverMail } from '~/mail/lib/sources'
import { readReadyMail } from '~/mail/lib/ready_mail'
import { mailLock, setEncryption, type EncryptionStatus } from '~/mail/lib/encryption_state'
import { loadDeviceMailboxes, problemHere, signedInHere } from '~/mail/lib/device_mail'
import { openPrivateMail, privateLocked, privateMail } from '~/mail/lib/private_mail'
import { loadMailKeys } from '~/mail/lib/sealed'

export type AccountSummary = {
  id: number
  /** Kept on this computer (negative id). */
  local?: boolean
  provider: 'imap' | 'google' | 'microsoft' | 'yahoo' | 'proton'
  label: string
  emailAddress: string | null
  displayName: string | null
  signature: string | null
  isDefault: boolean
  /** Its Inbox is part of the unified one (missing from an older server: it is). */
  inUnifiedInbox?: boolean
  /** New mail in it shows a notification, on devices that have those on. */
  notify?: boolean
  canFetch: boolean
  canSend: boolean
  lastSyncError: string | null
  /** Only this person's own devices fetch and send its mail (lib/private_mail.ts). */
  private?: boolean
  /** Older mail is still coming in (missing from older servers). */
  backfilling?: boolean
}

/** Synced mail kept on the server, against its cap (limit null: no cap). */
export type MailStorage = { used: number; limit: number | null }

/** The kinds of account this server can add. */
export type MailProviders = {
  google: boolean
  /** Gmail on Google's own page, else only with an app password made there (missing from older servers). */
  gmail?: 'oauth' | 'password'
  microsoft: boolean
  /** On Yahoo's own page, or with an app password made there (missing from older servers). */
  yahoo?: 'oauth' | 'password'
  /** The bridge once built into the server: not offered. */
  proton: boolean
  /** Proton Mail Bridge on the server (missing from older servers). */
  protonMail?: boolean
  /** Whether Proton accounts can be used from other mail apps too. */
  protonMailApps: boolean
}

export type State = {
  mail: {
    canFetch: boolean
    accounts: AccountSummary[]
    providers?: MailProviders
    storage?: MailStorage
    /** Whether the server has any mail of theirs (missing from an older one: it may). */
    keepsMail?: boolean
    /** The website's client ids at the providers, for Private mailboxes there. */
    website?: WebsiteApps
    /** Whether the server keeps its mail encrypted (missing from an older one). */
    encryption?: EncryptionStatus
  } | null
  ai: { enabled: boolean; downloadsAllowed: boolean } | null
}

const state = reactive<State>({ mail: null, ai: null })

/** Private mailboxes, from this device's copy of the vault: the server knows of none. */
const own = computed((): AccountSummary[] => {
  void privateMail.version
  const boxes = privateMail.here?.settings.mailboxes() ?? []
  return boxes.map((box) => ({
    id: box.id,
    private: true,
    provider: box.provider,
    label: box.label,
    emailAddress: box.emailAddress,
    displayName: box.displayName,
    signature: box.signature,
    isDefault: box.isDefault,
    inUnifiedInbox: box.inUnifiedInbox,
    notify: box.notify,
    canFetch: signedInHere(box.id),
    canSend: true,
    lastSyncError: problemHere(box.id),
    backfilling: box.backfilling && signedInHere(box.id),
  }))
})

/** All there are, and one default From among them: a Private one's, if there is one. */
const whole = computed(() => {
  const { mail } = state
  if (!mail) return null
  const others = own.value.some(({ isDefault }) => isDefault)
    ? mail.accounts.map((account) => ({ ...account, isDefault: false }))
    : mail.accounts
  const accounts = [...own.value, ...others]
  return { ...mail, accounts, canFetch: accounts.some(({ canFetch }) => canFetch) }
})

export const appState = reactive({
  get user() {
    return app.user
  },
  get mail() {
    return whole.value
  },
  get ai() {
    return state.ai
  },
})

/**
 * Whether the tab waits for this device's keys (components/mail_gate.vue): for
 * mail kept encrypted, or Private mail. Someone with other mail here, who may
 * have no Private mail at all, isn't kept from it (components/sign_in_here.vue).
 */
export const mailGated = computed(
  () =>
    mailLock.value === 'locked' ||
    mailLock.value === 'changed' ||
    privateLocked.value === 'had' ||
    (privateLocked.value === 'maybe' && !whole.value?.accounts.length)
)

/** The mailboxes left out of the unified Inbox: they're only under their own names. */
export function leftOutOfInbox() {
  const accounts = whole.value?.accounts ?? []
  return accounts.filter((a) => a.inUnifiedInbox === false).map((a) => a.id)
}

/** The list a message is in, given which mailboxes are left out of the unified Inbox. */
export const listWith = (message: Parameters<typeof listOf>[0]) => listOf(message, leftOutOfInbox())

/** Opening the tab waits this long at most; then it opens with what it has. */
const FIRST_WAIT_MS = 8000

let mirroredOnce = false

/**
 * The server's state, with the accounts kept on this computer added (the
 * desktop app's mail engine, lib/local_engine.ts): they're Froms too, and
 * fetch mail. What can be added is the server's to say.
 */
export async function refreshAppState(timeoutMs?: number) {
  const account = app.user?.id
  const [next, here] = await both(
    () => request<State>('GET', '/api/mail/state', undefined, timeoutMs),
    () => localRequest<State>('GET', '/api/mail/state')
  )
  if (app.user?.id !== account) return
  if (next.mail && here?.mail) {
    const serverDefault = next.mail.accounts.some((a) => a.isDefault)
    next.mail = {
      ...next.mail,
      canFetch: next.mail.canFetch || here.mail.canFetch,
      accounts: [
        ...next.mail.accounts,
        // One default From: the server's, if it has one.
        ...here.mail.accounts.map((a) => ({ ...a, isDefault: a.isDefault && !serverDefault })),
      ],
    }
  }
  setEncryption(next.mail?.encryption)
  serverMail.keeps = next.mail?.keepsMail !== false
  Object.assign(state, next)
  await loadMailKeys()
  await openPrivateMail()
  await loadDeviceMailboxes(next.mail?.website).catch(() => undefined)
  // The website, back from a provider's sign-in page that the whole tab went to.
  if (next.mail?.website) {
    void import('~/mail/lib/sign_in_return').then(({ finishSignInReturn }) =>
      finishSignInReturn(() => refreshAppState())
    )
  }
  // Settings go where they belong now, and copies of them are brought up to date.
  void import('~/mail/lib/mail').then(({ settleHome, mirrorSettings }) => {
    if (privateMail.here) return settleOnce(settleHome)
    if (here && !mirroredOnce) {
      mirroredOnce = true
      return mirrorSettings().catch(() => (mirroredOnce = false))
    }
  })
}

let settling: Promise<unknown> | null = null
const settleOnce = (settle: () => Promise<void>) =>
  (settling ??= settle()
    .catch((error) => console.warn('Settings not settled', error))
    .finally(() => (settling = null)))

/**
 * Loads it once, before the first page of the tab (see mail/routes.ts). Never
 * throws. What this device has shows first: Private mail, or what the iPhone
 * fetched ahead. The server is asked after.
 */
export async function ensureAppState() {
  if (state.mail || !app.user) return
  const [ready] = await Promise.all([readReadyMail(), openPrivateMail()])
  if (ready || privateMail.here) {
    await loadDeviceMailboxes().catch(() => undefined)
    if (ready) serverMail.keeps = ready.state.mail?.keepsMail !== false
    else if (privateMail.here) serverMail.keeps = privateMail.here.settings.home === 'server'
    if (!state.mail)
      Object.assign(state, ready?.state ?? { mail: { canFetch: false, accounts: [] } })
    void refreshAppState().catch(() => undefined)
    return
  }
  await refreshAppState(FIRST_WAIT_MS).catch(() => undefined)
}

watch(
  () => app.user?.id,
  () => Object.assign(state, { mail: null, ai: null })
)
