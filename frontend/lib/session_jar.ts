/**
 * The apps' cookies for the server (session, remember-me, CSRF token),
 * kept in the Keychain through the app's SecureStore plugin. The bundled
 * app can't hold them as cookies: its origin is capacitor://localhost. The
 * desktop app keeps them the same way, with the system's keychain.
 *
 * Read once per launch, then kept in memory; every response that changes
 * them saves the new jar. Not used on the website, where they're cookies.
 */
import { mergeJar, type SessionJar as Jar } from '@shared/session_jar'
import { desktop } from '~/lib/desktop'
import { sessionStore } from '~/lib/secure_store'

let current: Jar | null = null
let loading: Promise<Jar> | null = null

// The desktop app has several windows, all signed in with the same jar.
desktop?.onSessionChanged((jar) => (current = jar ? (JSON.parse(jar) as Jar) : {}))

/** What the app's plugin says while the iPhone hasn't been unlocked since it restarted. */
const LOCKED = 'LOCKED'

/**
 * Rejects while the Keychain can't be read yet. Going on with an empty jar
 * would sign out: the server's reply would then replace the one kept.
 */
export function loadSessionJar(): Promise<Jar> {
  if (current) return Promise.resolve(current)
  loading ??= sessionStore
    .read()
    .then(({ jar }) => (jar ? (JSON.parse(jar) as Jar) : {}))
    .catch((error) => {
      if (error?.code === LOCKED) throw error
      return {}
    })
    .then((jar) => (current = jar))
    .finally(() => (loading = null))
  return loading
}

/** The jar as last loaded or saved, for code that can't wait (or null before the first load). */
export const peekSessionJar = (): Jar | null => current

/** Keeps what a reply changed: `sent` is the jar it was asked with, `received` the one it brought. */
export async function saveSessionJar(sent: Jar, received: Jar) {
  const jar = mergeJar(await loadSessionJar(), sent, received)
  const changed = JSON.stringify(jar) !== JSON.stringify(current)
  current = jar
  if (changed) await sessionStore.save(JSON.stringify(jar)).catch(() => undefined)
}

/** Signing out: nothing of the session stays on the phone. */
export async function clearSessionJar() {
  current = {}
  await sessionStore.remove().catch(() => undefined)
}
