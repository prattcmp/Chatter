/**
 * One E2EE client per signed-in user for the whole app session, kept
 * alive across Inertia page visits (layouts stay mounted, and this module
 * state does too).
 */
import { shallowRef, triggerRef } from 'vue'
import { E2eeClient, type E2eeStatus } from '~/lib/e2ee/client'
import { reconnectKeystore } from '~/lib/e2ee/keystore'
import { hasSecureStore, savedPassword } from '~/lib/secure_store'

/**
 * Loading the keys never waits on the person, so it takes seconds at most.
 * Past this it's stuck (a dead storage connection, a request that never
 * ends): say so, and let "Try again" start over.
 */
const OPEN_TIMEOUT_MS = 15_000

class StuckError extends Error {
  constructor() {
    super('Your encryption keys are taking too long to load. Try again.')
  }
}

function withTimeout<T>(work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StuckError()), OPEN_TIMEOUT_MS)
  })
  return Promise.race([work, stuck]).finally(() => clearTimeout(timer))
}

type User = { id: number; email: string | null; passwordId: string; fullName: string | null }

const client = shallowRef<E2eeClient | null>(null)
const status = shallowRef<E2eeStatus>('loading')
const error = shallowRef<string | null>(null)
/** Just unlocked without a passkey: the gate stays up to offer adding one. */
const offerPasskey = shallowRef(false)
let opening: Promise<E2eeClient> | null = null
let openedFor: number | null = null

async function open(user: User) {
  if (openedFor !== user.id) {
    opening = null
    client.value = null
    status.value = 'loading'
  }
  openedFor = user.id
  error.value = null
  // A stuck attempt that finishes after its timeout is ignored: the race
  // has already rejected, so this `then` never runs for it.
  opening ??= withTimeout(E2eeClient.open(user)).then((c) => {
    client.value = c
    status.value = c.status
    return c
  })
  try {
    return await opening
  } catch (e) {
    opening = null
    // Otherwise "Try again" would wait on the same dead connection.
    if (e instanceof StuckError) reconnectKeystore()
    error.value = (e as Error).message
    throw e
  }
}

/** Re-reads the client after a setup/unlock/sign-out step: its status, and the ways to unlock. */
function sync() {
  if (!client.value) return
  status.value = client.value.status
  // The client isn't reactive, and may have read new ones from the server.
  triggerRef(client)
}

export function useE2ee() {
  return { client, status, error, offerPasskey, open, sync }
}

/** Run before this browser's keys are wiped (see use_chat.ts). */
let beforeForget: (() => Promise<unknown>) | null = null

export function onForgetDevice(work: () => Promise<unknown>) {
  beforeForget = work
}

/**
 * Revokes this browser's device and wipes local keys (before logging out),
 * along with the PIN and the password saved on this iPhone.
 */
export async function forgetThisDevice(user?: { id: number; passwordId: string }) {
  if (user && hasSecureStore()) {
    await savedPassword(user.passwordId)
      .remove()
      .catch(() => undefined)
  }
  await beforeForget?.()
  if (client.value) await client.value.forgetThisDevice()
  else if (user) await E2eeClient.forgetDeviceOf(user.id)
  client.value = null
  opening = null
  openedFor = null
  status.value = 'loading'
}
