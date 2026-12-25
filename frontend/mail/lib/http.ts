/**
 * The Email tab's requests, over the app's own way to talk to the server
 * (lib/http.ts): the same session, on the website and in the apps. Data is
 * under /api/mail; signed out elsewhere, the app goes to sign-in.
 */
import { safeAppPath } from '@shared/safe_url'
import { appState, refreshAppState } from '~/lib/app_state'
import { ApiError, request as send } from '~/lib/http'
import { retryPage, router } from '~/router'

export { ApiError, OfflineError, API_ORIGIN } from '~/lib/http'
export { download } from '~/lib/download'

/** Syncing with a slow mail server can take a while. */
const REQUEST_TIMEOUT_MS = 60_000
/** A 25 MB file over a phone connection. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000

/** The session ended (here or from another device): to sign-in, and back here after. */
async function signedOut() {
  await refreshAppState().catch(() => undefined)
  if (!appState.user) retryPage()
}

export async function request<T = any>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS
): Promise<T> {
  try {
    const reply = await send<T>(method, path, body, { timeoutMs })
    if (reply.next) {
      // A step to finish first (the name, for a new account).
      void router.push(safeAppPath(reply.next) ?? '/chats')
      throw new Error('Finish signing in first.')
    }
    return reply.body
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) void signedOut()
    throw error
  }
}

export const api = {
  get: <T = any>(path: string) => request<T>('GET', path),
  post: <T = any>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T = any>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T = any>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  delete: <T = any>(path: string) => request<T>('DELETE', path),
}
