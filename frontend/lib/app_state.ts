/**
 * What every screen needs to know: who is signed in and how the server is
 * set up (GET /app-state). Fetched when the app starts and after signing in
 * or out. The last answer is kept on this device, so the app can open
 * offline and still know whose chats to show; signing out deletes it.
 */
import { reactive, readonly } from 'vue'
import { OfflineError, request } from '~/lib/http'
import { appLock } from '~/lib/app_lock'

export type User = {
  id: number
  fullName: string | null
  email: string | null
  phone: string | null
  /** Optional, for people to start a chat with (`@name`). Never for signing in. */
  username?: string | null
  passwordId: string
  initials: string
  createdAt: string
  updatedAt: string | null
}

type ServerState = {
  authEnabled: boolean
  user: User | null
  /** Whether this session stays signed in ("Keep me signed in" on /login). */
  remembered?: boolean
  smsEnabled: boolean
  legal: { terms: boolean; privacy: boolean }
}

const STORAGE_KEY = 'chatter.app_state'

/**
 * Where the pages that open offline keep their last data (router.ts), one
 * key per path. The Security page's holds the email and phone numbers, so
 * these go when the account does.
 */
export const PAGE_CACHE_PREFIX = 'chatter.page:'

const state = reactive({
  authEnabled: true,
  user: null as User | null,
  remembered: false,
  smsEnabled: false,
  legal: { terms: false, privacy: false },
  /** Whether the state above came from the server or the saved copy. */
  loaded: false,
  /** The last attempt to reach the server failed. */
  offline: false,
})

export const appState = readonly(state)

/** The app's state, for components. */
export const useAppState = () => appState

function saved(): ServerState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as ServerState) : null
  } catch {
    return null
  }
}

function save(value: ServerState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Storage unavailable (private mode): the app just can't open offline.
  }
}

function apply(value: ServerState) {
  state.authEnabled = value.authEnabled
  state.user = value.user
  state.remembered = !!value.remembered
  state.smsEnabled = value.smsEnabled
  state.legal = value.legal
  state.loaded = true
}

/** Whether this device has a saved copy with someone signed in (so their chats can open offline). */
export function hasSavedUser() {
  return !!saved()?.user
}

/**
 * Asks the server. Offline, falls back to the saved copy (and says so in
 * `offline`); with nothing saved, the app shows that it can't connect.
 * `timeoutMs` shortens how long to wait (see request()).
 */
export async function refreshAppState(options: { timeoutMs?: number } = {}) {
  try {
    const { body: value } = await request<ServerState>('GET', '/app-state', undefined, options)
    apply(value)
    state.offline = false
    save(value)
    // The Face ID lock is only for a session that stays signed in: never
    // left on once signed out, here or from elsewhere (see lib/app_lock.ts).
    if (!value.user || !value.remembered) appLock.turnOff()
  } catch (error) {
    if (!(error instanceof OfflineError)) throw error
    state.offline = true
    const copy = saved()
    if (copy) apply(copy)
  }
  return appState
}

/**
 * Loads the state once (the router's first navigation waits for it, no
 * longer than `timeoutMs`).
 */
let first: Promise<unknown> | null = null
export function ensureAppState(options: { timeoutMs?: number } = {}) {
  first ??= refreshAppState(options).catch((error) => {
    first = null
    throw error
  })
  return first
}

/**
 * Signing out: delete the saved copy and the pages kept for offline, so the
 * app can't open offline as this account. The screen keeps showing it until
 * the sign-out reply moves on.
 */
export function forgetSavedAppState() {
  try {
    localStorage.removeItem(STORAGE_KEY)
    const pages = Object.keys(localStorage).filter((key) => key.startsWith(PAGE_CACHE_PREFIX))
    for (const key of pages) localStorage.removeItem(key)
  } catch {
    // Nothing saved.
  }
}

/** Forget the account on this device, on screen too. */
export function forgetAppState() {
  state.user = null
  state.remembered = false
  forgetSavedAppState()
}
