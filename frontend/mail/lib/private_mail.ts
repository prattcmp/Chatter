/**
 * This person's Private mail, open on this page: their vault as this device
 * has it, and what the Email tab does with it (shared/mail/private). Lists,
 * searches and changes all happen here. The Chatter server only passes sealed
 * pieces between their devices.
 *
 * Fetching and sending are the engine's (lib/device_mail.ts).
 */
import { computed, shallowReactive, watch } from 'vue'
import { fetchPasses } from '@shared/chat/passes'
import { type Around, PrivateMail, Refused } from '@shared/mail/private/core'
import { settleSilent } from '@shared/mail/private/outbox'
import { mergeRecords } from '@shared/mail/private/records'
import { PrivateSettings } from '@shared/mail/private/settings'
import { type Sender, Writing } from '@shared/mail/private/writing'
import type { MailVaultKeys } from '@shared/mail/vault/seal'
import { MailVault } from '@shared/mail/vault/vault'
import { useE2ee } from '~/composables/use_e2ee'
import { anonymous } from '~/lib/anonymous'
import { appState as app } from '~/lib/app_state'
import { mailVaultKeysOf } from '~/lib/e2ee/client'
import { ApiError, api } from '~/lib/http'
import { PageStore, deletePageStore } from '~/mail/lib/private_store'

export type Here = {
  account: number
  keys: MailVaultKeys
  vault: MailVault
  mail: PrivateMail
  writing: Writing
  settings: PrivateSettings
}

export const privateMail = shallowReactive({
  here: null as Here | null,
  /**
   * 'closed': not looked yet, or Chatter wasn't reached. 'locked': this device
   * needs its keys first. 'none': this person has no Private mail.
   */
  status: 'closed' as 'closed' | 'locked' | 'none' | 'ready',
  /** The first time on this device: it's still coming in. */
  filling: false,
  /** Goes up whenever something in it changed. */
  version: 0,
})

/**
 * Whether this device needs its keys first. 'had': there was Private mail
 * here before. 'maybe': there are keys, and only they can tell.
 */
export const privateLocked = computed(() => {
  if (privateMail.status !== 'locked') return null
  if (hasBefore()) return 'had'
  return ['locked', 'pin'].includes(keysStatus.value) ? 'maybe' : null
})

const { client, status: keysStatus, open: openKeys } = useE2ee()

/** So it's known while the keys are locked. */
const SEEN = 'chatter.mail.private'
function hasBefore() {
  try {
    return localStorage.getItem(SEEN) === String(app.user?.id)
  } catch {
    return false
  }
}
function remember(user: number | null) {
  try {
    if (user) localStorage.setItem(SEEN, String(user))
    else localStorage.removeItem(SEEN)
  } catch {
    // Then the tab opens with a word less.
  }
}

/* --------------------------------- Around --------------------------------- */

/** What the rest of the app does for it, set as that loads (lib/mail.ts, lib/device_mail.ts). */
export const around: Around & { senders(): Sender[]; changed(): void } = {
  fullName: () => app.user?.fullName ?? '',
  senders: () => [],
  /** Something changed here, and has reached the vault. */
  changed: () => undefined,
}

/* --------------------------------- Opening -------------------------------- */

let opening: Promise<void> | null = null

/** Opens it, if this person has any and their keys are here. Never throws. */
export function openPrivateMail() {
  opening ??= find()
    .catch((error) => console.warn('Private mail did not open', error))
    .finally(() => (opening = null))
  return opening
}

async function find() {
  const user = app.user?.id
  if (!user || privateMail.here?.account === user) return
  const look = () => mailVaultKeysOf(user, client.value).catch(() => null)
  let keys = await look()
  if (!keys && keysStatus.value === 'loading') {
    // A device that's new to this person: what they signed in with may open them.
    await openKeys({ ...app.user! }).catch(() => undefined)
    keys = await look()
  }
  if (app.user?.id !== user) return
  if (!keys) {
    privateMail.status = 'locked'
    return
  }
  const vault = await openVault(keys)
  if (vault.known) return void (app.user?.id === user && begin(user, keys, vault))
  // It shows as it comes in: a whole mailbox may take a while.
  const first = Promise.withResolvers<void>()
  const stop = vault.onChange(() => first.resolve())
  const whole = vault.sync()
  try {
    await Promise.race([first.promise, whole])
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error
    if (app.user?.id === user) privateMail.status = 'none'
    return
  } finally {
    stop()
  }
  if (app.user?.id !== user) return
  privateMail.filling = true
  begin(user, keys, vault)
  void whole.catch(() => undefined).finally(() => (privateMail.filling = false))
}

async function openVault(keys: MailVaultKeys) {
  const store = await PageStore.open(keys)
  let vault: MailVault | null = null
  await store.write(async () => vault?.saveWhole())
  vault = await MailVault.open(keys, store, anonymous, mergeRecords)
  stores.set(vault, store)
  return vault
}
const stores = new WeakMap<MailVault, PageStore>()

/** Makes the vault, for a first Private mailbox. The keys must be unlocked. */
export async function startPrivateMail(): Promise<Here> {
  await openPrivateMail()
  if (privateMail.here) return privateMail.here
  const user = app.user!
  await openKeys({ ...user })
  const keys = keysStatus.value === 'ready' ? await mailVaultKeysOf(user.id, client.value) : null
  if (!keys) throw new Error('Unlock your messages first.')
  const vault = await openVault(keys)
  const [pass] = await fetchPasses(api, 1, anonymous)
  // Nothing says whose it is: the pass is signed without the server knowing which it signed.
  await anonymous('vault/create', { ...vault.access, pass })
  await vault.sync()
  begin(user.id, keys, vault)
  return privateMail.here!
}

function begin(account: number, keys: MailVaultKeys, vault: MailVault) {
  const mail = new PrivateMail(vault, around)
  const writing = new Writing(mail, () => around.senders())
  const settings = new PrivateSettings(mail)
  Object.assign(privateMail, { here: { account, keys, vault, mail, writing, settings } })
  privateMail.status = 'ready'
  privateMail.version++
  remember(account)
  vault.onChange(noticed)
  void syncPrivateMail()
  setTimeout(() => void tidy(vault), 60_000)
}

async function tidy(vault: MailVault) {
  if (privateMail.here?.vault !== vault) return
  const live = new Set<string>()
  for (const [, { body, files }] of vault.all<{
    body: unknown
    files: { blob: string; parts: number }[]
  }>('message')) {
    if (typeof body === 'string') live.add(vault.idOf(body))
    for (const { blob, parts } of files) {
      for (let part = 0; part < parts; part++) live.add(vault.idOf(`${blob}/${part}`))
    }
  }
  await stores
    .get(vault)
    ?.tidy(live)
    .catch(() => undefined)
}

/* --------------------------- Keeping up, both ways -------------------------- */

const FLUSH_AFTER_MS = 400
const RETRY_MS = 15_000
const LOOK_EVERY_MS = 45_000

/** Between this person's tabs and windows: one of them changed something. */
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(SEEN)
channel?.addEventListener('message', () => void syncPrivateMail())

let noticing: ReturnType<typeof setTimeout> | undefined
let flushing: ReturnType<typeof setTimeout> | undefined

function noticed() {
  // Many at once, while mail comes in: the lists needn't follow each.
  noticing ??= setTimeout(() => {
    noticing = undefined
    privateMail.version++
  }, 50)
  if (privateMail.here?.vault.waiting) flushSoon()
}

function flushSoon(after = FLUSH_AFTER_MS) {
  clearTimeout(flushing)
  flushing = setTimeout(() => void flushPrivateMail().catch(() => flushSoon(RETRY_MS)), after)
}

/** Gives the server what changed here. Throws if it can't be reached: it's kept here, and tried again. */
export async function flushPrivateMail() {
  const { here } = privateMail
  if (!here) return
  await here.vault.save()
  if (!here.vault.waiting) return
  await here.vault.flush()
  channel?.postMessage('changed')
  around.changed()
}

let syncing: Promise<boolean> | null = null

/** Takes in what the person's other devices did. False: the server wasn't reached. */
export function syncPrivateMail() {
  syncing ??= (async () => {
    const { here } = privateMail
    if (!here) return true
    try {
      await here.vault.sync()
      await settleSilent(here.vault)
      here.mail.wakeDue()
      return true
    } catch {
      return false
    } finally {
      syncing = null
    }
  })()
  return syncing
}

setInterval(() => {
  if (document.visibilityState === 'visible') void syncPrivateMail()
}, LOOK_EVERY_MS)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void syncPrivateMail()
  else void flushPrivateMail().catch(() => undefined)
})

/* ---------------------------------- Using --------------------------------- */

/** Does something with it, and says no the way the server would. */
export async function inPrivate<T>(work: (here: Here) => T | Promise<T>): Promise<T> {
  const { here } = privateMail
  if (!here) throw new Error('Unlock your messages to use your Private mail.')
  try {
    return await work(here)
  } catch (error) {
    throw error instanceof Refused ? new ApiError(error.status, error.body) : error
  }
}

/* --------------------------------- Leaving -------------------------------- */

function close() {
  clearTimeout(flushing)
  Object.assign(privateMail, { here: null, status: 'closed', filling: false })
  privateMail.version++
}

/** Signing out: this device's copy goes. The vault stays, for the others. */
export async function forgetPrivateMail() {
  await flushPrivateMail().catch(() => undefined)
  close()
  remember(null)
  await deletePageStore()
}

/** Deleting the account: the vault goes, with everything in it. */
export async function removePrivateMail() {
  await openPrivateMail()
  const { here } = privateMail
  if (!here) return
  await anonymous('vault/remove', here.vault.access).catch((error) => {
    if (!(error instanceof ApiError && error.status === 404)) throw error
  })
  close()
}

// Unlocked, set up or reset, here or in another tab: other keys may open another vault.
watch(keysStatus, async (now) => {
  if (now !== 'ready') return
  const { here } = privateMail
  const user = app.user?.id
  if (here && user) {
    const keys = await mailVaultKeysOf(user, client.value).catch(() => null)
    if (!keys || keys.id === here.keys.id) return
    close()
  }
  await openPrivateMail()
})
watch(
  () => app.user?.id,
  () => close(),
  { flush: 'sync' }
)
