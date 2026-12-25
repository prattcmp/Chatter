/**
 * The apps' cookies for the server (session, remember-me, CSRF token),
 * kept in the Keychain through the app's SecureStore plugin. The bundled
 * app can't hold them as cookies: its origin is capacitor://localhost. The
 * desktop app keeps them the same way, with the system's keychain.
 *
 * Read once per launch, then kept in memory; every response that changes
 * them saves the new jar. Not used on the website, where they're cookies.
 */
import { desktop } from '~/lib/desktop'
import { sessionStore } from '~/lib/secure_store'

type Jar = Record<string, string>

let current: Jar | null = null
let loading: Promise<Jar> | null = null

// The desktop app has several windows, all signed in with the same jar.
desktop?.onSessionChanged((jar) => (current = jar ? (JSON.parse(jar) as Jar) : {}))

export function loadSessionJar(): Promise<Jar> {
  if (current) return Promise.resolve(current)
  loading ??= sessionStore
    .read()
    .then(({ jar }) => (jar ? (JSON.parse(jar) as Jar) : {}))
    .catch(() => ({}))
    .then((jar) => (current = jar))
    .finally(() => (loading = null))
  return loading
}

/** The jar as last loaded or saved, for code that can't wait (or null before the first load). */
export const peekSessionJar = (): Jar | null => current

export async function saveSessionJar(jar: Jar) {
  const changed = JSON.stringify(jar) !== JSON.stringify(current)
  current = jar
  if (changed) await sessionStore.save(JSON.stringify(jar)).catch(() => undefined)
}

/** Signing out: nothing of the session stays on the phone. */
export async function clearSessionJar() {
  current = {}
  await sessionStore.remove().catch(() => undefined)
}
