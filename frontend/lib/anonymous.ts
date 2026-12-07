/**
 * Requests about chats. They must never say who's asking: no cookies, no
 * referrer, and everything in the body (see AnonymousGatewayMiddleware).
 */
import { ApiError, UNREACHABLE } from '~/lib/e2ee/api'

function request(operation: string, body: object, signal?: AbortSignal) {
  return fetch(`/m/${operation}`, {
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
    throw new Error(UNREACHABLE)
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
