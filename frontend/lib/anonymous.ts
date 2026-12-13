/**
 * Requests about chats. They must never say who's asking: no cookies, no
 * session header, no referrer, and everything in the body (see
 * AnonymousGatewayMiddleware). So these use plain fetch, never lib/http's
 * request(), which adds the session.
 */
import { ApiError, OfflineError, apiUrl } from '~/lib/http'

function request(operation: string, body: object, signal?: AbortSignal) {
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
  const response = await request(operation, body).catch(() => {
    throw new OfflineError()
  })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data)
  return data as T
}

/** Calls `onArrival` whenever a message lands in one of `boxes`. Ends when the connection does. */
export async function watchMailboxes(
  boxes: { id: string; read: string }[],
  signal: AbortSignal,
  onArrival: () => void
) {
  const response = await request('mailbox/watch', { boxes }, signal)
  if (!response.ok || !response.body) throw new ApiError(response.status, null)
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    if (value.trim()) onArrival() // empty lines only keep the connection open
  }
}
