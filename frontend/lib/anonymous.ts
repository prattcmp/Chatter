/**
 * Requests about chats. They must never say who's asking: no cookies, no
 * session header, no referrer, and everything in the body (see
 * AnonymousGatewayMiddleware). So these use plain fetch, never lib/http's
 * request(), which adds the session.
 */
import { ApiError, OfflineError, REQUEST_TIMEOUT_MS, apiUrl, deadline } from '~/lib/http'

/** Images and video parts (up to 6 MB, more as base64) take a while on a slow connection. */
const SLOW_OPERATIONS = new Set([
  'blob/put',
  'blob/part',
  'blob/get',
  'vault/blob/put',
  'vault/blob/get',
  'vault/blobs/put',
  'vault/blobs/get',
  // A page of a large vault, on a phone.
  'vault/read',
])
const SLOW_TIMEOUT_MS = 120_000
/** The server pings a watch every 25s: this long without a word, it's gone. */
const WATCH_IDLE_MS = 60_000

function request(operation: string, body: object, signal: AbortSignal) {
  return fetch(apiUrl(`/m/${operation}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
    signal,
  })
}

export async function anonymous<T>(operation: string, body: object): Promise<T> {
  const timeout = SLOW_OPERATIONS.has(operation) ? SLOW_TIMEOUT_MS : REQUEST_TIMEOUT_MS
  // The signal also covers reading the body.
  const response = await request(operation, body, deadline(timeout)).catch(() => {
    throw new OfflineError()
  })
  const text = await response.text().catch(() => {
    throw new OfflineError()
  })
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // Not JSON (a proxy's error page).
  }
  if (!response.ok) throw new ApiError(response.status, data)
  return data as T
}

/**
 * Calls `onArrival` whenever a message lands in one of `boxes`. Ends when the
 * connection does, or throws once it has gone quiet for too long.
 */
export async function watchMailboxes(
  boxes: { id: string; read: string }[],
  signal: AbortSignal,
  onArrival: () => void
) {
  const quiet = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(() => quiet.abort(), WATCH_IDLE_MS)
  }
  heard()
  try {
    const both = AbortSignal.any([signal, quiet.signal])
    const response = await request('mailbox/watch', { boxes }, both)
    if (!response.ok || !response.body) throw new ApiError(response.status, null)
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      heard()
      if (value.trim()) onArrival() // empty lines only keep the connection open
    }
  } finally {
    clearTimeout(timer)
  }
}
