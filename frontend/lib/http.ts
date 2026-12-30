/**
 * The app's one way to talk to the server. Pages and forms keep their URLs:
 * asking for JSON gets a page's data or a form's outcome (see
 * JsonNavigationMiddleware on the server).
 *
 * - On the website everything is same-origin: cookies carry the session.
 * - Every response carries a fresh CSRF token in `X-Chatter-Csrf`, kept in
 *   memory and sent back as `X-CSRF-Token` (see CsrfHeaderMiddleware on the
 *   server). It used to be a cookie, which any script on the page could read.
 * - The iOS app runs its bundled copy of this code (so it opens offline)
 *   from capacitor://localhost, where the server's cookies can't stick. It
 *   keeps them as a jar in the Keychain instead and sends it in
 *   `X-Chatter-Session` (see SessionHeaderMiddleware on the server). The
 *   desktop app does the same from app://chatter.
 *
 * Anonymous chat traffic (/m/*) doesn't come through here: it must never
 * carry the session (see lib/anonymous.ts).
 */
import { Capacitor } from '@capacitor/core'
import { sessionRenewal } from '@shared/session_renewal'
import { unreachableReply } from '@shared/startup'
import { desktop } from '~/lib/desktop'
import { loadSessionJar, peekSessionJar, saveSessionJar } from '~/lib/session_jar'

export const UNREACHABLE = "Can't reach Chatter. Check your connection and try again."
export const SERVER_TROUBLE = 'Chatter is having trouble right now. Try again in a moment.'

/**
 * How long a request may take before it counts as unreachable. Without a
 * limit, a connection that died silently (as after iOS suspends the app)
 * would keep a request open, and whatever waits on it, for good.
 */
export const REQUEST_TIMEOUT_MS = 30_000

/** Like AbortSignal.timeout, but on setTimeout, which tests can fast-forward. */
export function deadline(ms: number) {
  const controller = new AbortController()
  setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms)
  return controller.signal
}

const NEXT_HEADER = 'X-Chatter-Next'
const PAGE_HEADER = 'X-Chatter-Page'
const SESSION_HEADER = 'X-Chatter-Session'
const CSRF_HEADER = 'X-Chatter-Csrf'

/**
 * Running as an app's bundled copy: the iOS app's, from capacitor://localhost,
 * or the desktop app's. Older
 * app builds load the website itself (https) inside the app instead: they
 * keep using cookies, like a browser.
 */
export const bundled =
  !!desktop || (Capacitor.isNativePlatform() && location.protocol === 'capacitor:')

/**
 * Where the server is: this origin on the website; set at build time for
 * the apps (VITE_API_ORIGIN, see vite.config.ts).
 */
export const API_ORIGIN = bundled ? (import.meta.env.VITE_API_ORIGIN as string) : ''

/** A full URL for a server path, e.g. for the anonymous gateway or a link. */
export const apiUrl = (path: string) => `${API_ORIGIN}${path}`

export type Flash = { success?: string; error?: string }
export type FieldErrors = Record<string, string>

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: any
  ) {
    super(
      body?.flash?.error ??
        body?.error ??
        (status >= 500
          ? SERVER_TROUBLE
          : (body?.errors?.[0]?.message ?? body?.message ?? `Request failed (${status})`))
    )
  }

  /** Field errors (422) as one message per field, the way forms show them. */
  get fields(): FieldErrors {
    const errors: FieldErrors = {}
    for (const error of this.body?.errors ?? []) {
      if (error?.field && !errors[error.field]) errors[error.field] = error.message
    }
    return errors
  }
}

/** The server couldn't be reached at all (offline, or it's down). */
export class OfflineError extends Error {
  constructor() {
    super(UNREACHABLE)
  }
}

let deviceId: string | null = null

/** This browser's encryption device, sent with every request (see e2ee/client.ts). */
export function setDeviceId(id: string | null) {
  deviceId = id
}

let deviceToken: string | null = null

/**
 * The secret this browser got when it registered its device, sent only while
 * it revokes itself (see revokeLastDevice in e2ee/client.ts).
 */
export function setDeviceToken(token: string | null) {
  deviceToken = token
}

/**
 * The latest CSRF token the server sent. Any token from this session works,
 * so the newest is kept; before the first response there is none, and the
 * server's refusal brings one (see request()).
 */
let csrfToken: string | null = null

/** Asks who's signed in: what the app starts with, and enough to bring a lapsed session back. */
const APP_STATE = '/app-state'
/** How long other requests wait for that before they go anyway. */
const RENEWAL_TIMEOUT_MS = 10_000

const renewal = sessionRenewal(() =>
  exchange('GET', APP_STATE, undefined, deadline(RENEWAL_TIMEOUT_MS))
)

/**
 * Headers that identify this client: CSRF token, device and, in the apps,
 * the jar. After a while away, only once the session is back (see
 * shared/session_renewal.ts).
 */
export async function authHeaders(): Promise<Record<string, string>> {
  await renewal.ready()
  return currentHeaders()
}

async function currentHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {}
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken
  if (deviceId) headers['X-Chatter-Device'] = deviceId
  if (deviceToken) headers['X-Chatter-Device-Token'] = deviceToken
  if (bundled) headers[SESSION_HEADER] = JSON.stringify(await loadSessionJar())
  return headers
}

/**
 * The same headers without waiting, for callbacks that must set them right
 * away (the realtime connection). The iOS app's jar is in memory by the
 * time anything subscribes: the app reads it before it loads a page.
 */
export function authHeadersNow(): Record<string, string> {
  const headers: Record<string, string> = {}
  const jar = bundled ? (peekSessionJar() ?? {}) : null
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken
  if (deviceId) headers['X-Chatter-Device'] = deviceId
  if (jar) headers[SESSION_HEADER] = JSON.stringify(jar)
  return headers
}

/**
 * Keeps the CSRF token the server sent back and, in the apps, its cookies.
 * `sent` is the request's headers (from authHeaders), to tell what changed.
 */
export async function keepSession(response: Response, sent: Record<string, string>) {
  const token = response.headers.get(CSRF_HEADER)
  if (token) {
    csrfToken = token
    renewal.replied()
  }
  const jar = response.headers.get(SESSION_HEADER)
  if (!bundled || jar === null) return
  try {
    await saveSessionJar(JSON.parse(sent[SESSION_HEADER] ?? '{}'), JSON.parse(jar))
  } catch {
    // A garbled header: keep the jar we had.
  }
}

export type Reply<T = any> = {
  status: number
  /** Where the server sends the app next (a redirect, for a fetch). */
  next: string | null
  body: T
}

/** Shield's refusal of a missing or stale CSRF token (see the server's exception handler). */
const CSRF_REFUSED = 'E_BAD_CSRF_TOKEN'

/**
 * Sends a request and returns the server's reply. Throws OfflineError if
 * the server can't be reached (or doesn't answer within `timeoutMs`, by
 * default REQUEST_TIMEOUT_MS), and ApiError for any 4xx or 5xx.
 */
export async function request<T = any>(
  method: string,
  path: string,
  body?: unknown,
  options: { page?: string; timeoutMs?: number } = {}
): Promise<Reply<T>> {
  try {
    return await send<T>(method, path, body, options)
  } catch (error) {
    // No token yet (the first request since the page opened) or a stale one:
    // the refusal carried a fresh token, and nothing was done, so try once more.
    if (error instanceof ApiError && error.status === 403 && error.body?.code === CSRF_REFUSED) {
      return send<T>(method, path, body, options)
    }
    throw error
  }
}

async function send<T>(
  method: string,
  path: string,
  body: unknown,
  options: { page?: string; timeoutMs?: number }
): Promise<Reply<T>> {
  // Waiting for the session counts too, and the server's answer.
  const signal = deadline(options.timeoutMs ?? REQUEST_TIMEOUT_MS)
  const go = () => exchange<T>(method, path, body, signal, options.page)
  const leading = path === APP_STATE ? renewal.lead(go) : null
  if (leading) return leading
  const timedOut = new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true })
  )
  await Promise.race([renewal.ready(), timedOut])
  return go()
}

async function exchange<T>(
  method: string,
  path: string,
  body: unknown,
  signal: AbortSignal,
  page?: string
): Promise<Reply<T>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    // The iPhone's Keychain can't be read yet: like having no connection.
    ...(await currentHeaders().catch(() => {
      throw new OfflineError()
    })),
  }
  // A form with files sets its own type (with the boundary between its parts).
  const files = body instanceof FormData
  if (body !== undefined && !files) headers['Content-Type'] = 'application/json'
  // What "back" means to the server: the page the app is on.
  headers[PAGE_HEADER] = page ?? `${location.pathname}${location.search}`

  const response = await fetch(apiUrl(path), {
    method,
    headers,
    // The iOS app's session is in the jar, not in cookies.
    credentials: bundled ? 'omit' : 'same-origin',
    body: files ? body : body === undefined ? undefined : JSON.stringify(body),
    // Also covers reading the body below.
    signal,
  }).catch(() => {
    throw new OfflineError()
  })
  await keepSession(response, headers)
  // A proxy's error page isn't JSON.
  const text = await response.text().catch(() => {
    throw new OfflineError()
  })
  // A Wi-Fi sign-in page or a gateway's error page: not the server talking.
  if (unreachableReply(response.status, text)) throw new OfflineError()
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok) throw new ApiError(response.status, parsed)
  return { status: response.status, next: response.headers.get(NEXT_HEADER), body: parsed as T }
}

/** The JSON body of a request, for endpoints that just return data. */
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await request<T>(method, path, body)
  return reply.body
}
