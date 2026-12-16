/**
 * Opening the app on a poor connection (see frontend/router.ts). Nothing is
 * drawn until the first page has its data, so the first page can't wait on
 * the server as long as a later one: past a few seconds it opens from the
 * copy saved on this device (offline mode), and the app keeps trying the
 * server in the background.
 */

/** How long the first page waits for the server when it has a copy to open instead. */
export const STARTUP_WAIT_MS = 5_000

/**
 * One time limit shared by several steps (the app state, then the page):
 * returns what's left of `ms`, counted from now, each time it's called.
 */
export function timeBudget(ms: number, now: () => number = Date.now) {
  const end = now() + ms
  return () => Math.max(0, end - now())
}

/** Between background tries to reach the server: at once, then 5 s, 10 s, 20 s, … at most a minute. */
export function retryDelay(attempt: number) {
  if (attempt <= 0) return 0
  return Math.min(5_000 * 2 ** (attempt - 1), 60_000)
}

/**
 * Whether a reply asked for as JSON can't be Chatter's: a body that isn't
 * JSON on a success, or on a gateway error (502, 503, 504). That's whatever
 * stands between the app and the server answering (a Wi-Fi sign-in page, a
 * proxy that gave up), so the server counts as unreachable.
 */
export function unreachableReply(status: number, text: string) {
  const fromGateway = status === 502 || status === 503 || status === 504
  if (!(status >= 200 && status < 300) && !fromGateway) return false
  if (!text.trim()) return false
  try {
    JSON.parse(text)
    return false
  } catch {
    return true
  }
}
