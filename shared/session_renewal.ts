/**
 * How long after a reply the session is surely still there. The server keeps
 * one for 2 hours after its last request (config/session.ts); a little less,
 * for clocks and slow requests.
 */
export const SESSION_FRESH_MS = 110 * 60_000

/**
 * One request at a time may bring a lapsed session back. "Keep me signed in"
 * then replaces this device's token, so when several requests are due after a
 * while, one goes first and the others wait for it and go with what it
 * brought. If it fails, they go anyway, each with an outcome of its own.
 *
 * This only spares the server a rush: other tabs don't wait, and the first
 * one's reply can get lost, so the server copes with those itself
 * (RememberedSignInService).
 */
export function sessionRenewal(
  renew: () => Promise<unknown>,
  now: () => number = () => Date.now()
) {
  let freshUntil = 0
  let renewing: Promise<void> | null = null

  const share = (work: Promise<unknown>) => {
    const done = () => {
      renewing = null
    }
    renewing = work.then(done, done)
    return renewing
  }
  const fresh = () => now() < freshUntil

  return {
    /** The server replied, so the session has its full time again. */
    replied() {
      freshUntil = now() + SESSION_FRESH_MS
    },
    /** Settles once a request may go: at once, unless the session may have lapsed. Never rejects. */
    ready(): Promise<void> {
      if (fresh()) return Promise.resolve()
      return renewing ?? share(renew())
    },
    /** Lets this request be the one that goes first, or null if it's not needed or one is under way. */
    lead<T>(request: () => Promise<T>): Promise<T> | null {
      if (fresh() || renewing) return null
      const work = request()
      void share(work)
      return work
    },
  }
}
