/**
 * What the Email tab needs to know before it shows: your mail accounts, and
 * whether rules can ask a local AI model (GET /api/mail/state). Who is
 * signed in comes from the app's own state (lib/app_state.ts).
 */
import type { WebsiteApps } from '~/mail/lib/website_mail'
import { reactive, watch } from 'vue'
import type { Folder } from '@shared/mail/folders'
import { appState as app } from '~/lib/app_state'
import { request } from '~/mail/lib/http'
import { localRequest } from '~/mail/lib/local_engine'
import { both } from '~/mail/lib/sources'
import { readReadyMail } from '~/mail/lib/ready_mail'
import { deviceMailboxes, setEncryption, type EncryptionStatus } from '~/mail/lib/encryption_state'
import {
  giveKeys,
  keepOnlyDevices,
  loadDeviceMailboxes,
  signedInHere,
} from '~/mail/lib/device_mail'
import { loadMailKeys } from '~/mail/lib/sealed'

export type AccountSummary = {
  id: number
  /** Kept on this computer (negative id). */
  local?: boolean
  provider: 'imap' | 'google' | 'microsoft' | 'proton'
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
  /** 'devices': only this person's own devices fetch and send its mail (missing from older servers). */
  fetchedBy?: 'server' | 'devices'
  /** Always on only until then, for its vacation reply. */
  privateAgainAt?: string | null
  /** With 'devices': where a copy of what's sent is filed. */
  sentFolder?: string | null
  /** Older mail is still coming in (missing from older servers). */
  backfilling?: boolean
}

/** Synced mail kept on the server, against its cap (limit null: no cap). */
export type MailStorage = { used: number; limit: number | null }

/** The kinds of account this server can add. */
export type MailProviders = {
  google: boolean
  microsoft: boolean
  proton: boolean
  /** Whether Proton accounts can be used from other mail apps too. */
  protonMailApps: boolean
}

export type State = {
  mail: {
    canFetch: boolean
    accounts: AccountSummary[]
    providers?: MailProviders
    storage?: MailStorage
    /** The website's client ids at the providers, for Private mailboxes there. */
    website?: WebsiteApps
    /** Whether the server keeps its mail encrypted (missing from an older one). */
    encryption?: EncryptionStatus
  } | null
  ai: { enabled: boolean; downloadsAllowed: boolean } | null
}

const state = reactive<State>({ mail: null, ai: null })

export const appState = reactive({
  get user() {
    return app.user
  },
  get mail() {
    return state.mail
  },
  get ai() {
    return state.ai
  },
})

/** The mailboxes left out of the unified Inbox: they're only under their own names. */
export function leftOutOfInbox() {
  const accounts = state.mail?.accounts ?? []
  return accounts.filter((a) => a.inUnifiedInbox === false).map((a) => a.id)
}

/** The list a message is in: its folder, or its own mailbox if that isn't in the unified Inbox. */
export function listWith(message: { folder: Folder; mailAccountId?: number | null }) {
  const account = message.mailAccountId
  return message.folder === 'inbox' && account && leftOutOfInbox().includes(account)
    ? (`account-${account}` as const)
    : message.folder
}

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
  await loadDeviceMailboxes(next.mail?.website).catch(() => undefined)
  Object.assign(state, withDeviceMailboxes(next))
  // Always on now, or gone: this device's sign-in to it goes too.
  if (next.mail) {
    // Except one that's only Always on for a while.
    const back = next.mail.accounts.filter((one) => one.privateAgainAt).map((one) => one.id)
    await keepOnlyDevices(new Set([...deviceMailboxes.value, ...back]))
  }
  await loadMailKeys()
  await giveKeys().catch(() => undefined)
  // Mail found here: its copies of the server's settings are brought up to date once.
  if (here && !mirroredOnce) {
    mirroredOnce = true
    void import('~/mail/lib/mail').then(({ mirrorSettings }) =>
      mirrorSettings().catch(() => (mirroredOnce = false))
    )
  }
}

/** Mailboxes only devices fetch: this one, if it's signed in. Any can send, through one that is. */
function withDeviceMailboxes(next: State): State {
  if (!next.mail) return next
  const accounts = next.mail.accounts.map((account) =>
    account.fetchedBy === 'devices'
      ? { ...account, canFetch: signedInHere(account.id), canSend: true }
      : account
  )
  deviceMailboxes.value = new Set(
    accounts.filter((account) => account.fetchedBy === 'devices').map((account) => account.id)
  )
  const canFetch = next.mail.canFetch || accounts.some((account) => account.canFetch)
  return { ...next, mail: { ...next.mail, accounts, canFetch } }
}

/** Loads it once, before the first page of the tab (see mail/routes.ts). Never throws. */
export async function ensureAppState() {
  if (state.mail || !app.user) return
  // The iPhone has it already: the tab opens with that, and asks after.
  const ready = await readReadyMail()
  if (ready) {
    await loadDeviceMailboxes().catch(() => undefined)
    if (!state.mail) Object.assign(state, withDeviceMailboxes(ready.state))
    void refreshAppState().catch(() => undefined)
    return
  }
  await refreshAppState(FIRST_WAIT_MS).catch(() => undefined)
}

watch(
  () => app.user?.id,
  () => Object.assign(state, { mail: null, ai: null })
)
