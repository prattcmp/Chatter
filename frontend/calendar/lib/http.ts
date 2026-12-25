/**
 * The Calendar tab's requests, over the app's own way to talk to the server
 * (lib/http.ts): the same session, on the website and in the apps. Data is
 * under /api/calendar.
 */
import { Capacitor } from '@capacitor/core'
import { appState, refreshAppState } from '~/lib/app_state'
import { ApiError, request } from '~/lib/http'

export { ApiError, OfflineError, API_ORIGIN } from '~/lib/http'

/** In the phone app, where alarms are set with the system. */
export const isNative = Capacitor.isNativePlatform()

/** Reading a subscribed calendar's link can take the server a while. */
const REQUEST_TIMEOUT_MS = 45_000

type Query = Record<string, string | number | boolean | undefined | null>

export async function api<T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  options: { body?: unknown; query?: Query } = {}
): Promise<T> {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null) query.set(key, String(value))
  }
  const search = query.size ? `?${query}` : ''
  try {
    const reply = await request<T>(method, `/api/calendar${path}${search}`, options.body, {
      timeoutMs: REQUEST_TIMEOUT_MS,
    })
    // Sent elsewhere: a step to finish first (the name, for a new account).
    if (reply.next) throw new ApiError(401, { error: 'Finish signing in first.' })
    return reply.body
  } catch (error) {
    // The session ended elsewhere: the app finds out, and so does the page.
    if (error instanceof ApiError && error.status === 401 && appState.user) {
      void refreshAppState().catch(() => undefined)
    }
    throw error
  }
}
