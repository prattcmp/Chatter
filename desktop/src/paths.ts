/**
 * Which pages of the app may open where, and which addresses may leave it.
 * Kept apart from main.ts so it can be tested without Electron
 * (src/paths.test.ts).
 */

/** Where the bundled frontend runs; the server lets this origin in (config/cors.ts). */
export const ORIGIN = 'app://chatter'

/** The scheme of links that open this app from the browser. */
export const LINK_SCHEME = 'chatter'

/** A separate window shows only a mail message or the composer. */
export function isWindowPath(path: unknown): path is string {
  return (
    typeof path === 'string' && /^\/mail\/window\/(messages\/-?\d+|compose(\/-?\d+)?)$/.test(path)
  )
}

/** What a separate window may show in the main one: mail and its settings. */
export function isMainPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    /^\/(mail\/[a-z]+(--?\d+)?(\/(-?\d+|compose(\/-?\d+)?))?|settings\/email(\/[a-z]+)?)$/.test(
      path
    )
  )
}

/** A link someone clicked: opened in the default browser or mail app, nothing else. */
export function isExternalUrl(url: string) {
  try {
    return ['https:', 'http:', 'mailto:'].includes(new URL(url).protocol)
  } catch {
    return false
  }
}

/** The page's path, if `url` is one of this app's own pages. */
export function appPath(url: string) {
  try {
    const parsed = new URL(url)
    // Some versions of Node give app: URLs the origin "null".
    return `${parsed.protocol}//${parsed.host}` === ORIGIN ? parsed.pathname : null
  } catch {
    return null
  }
}

/** The bundled file for a request, or null when it would leave the bundle. */
export function bundledFile(root: string, pathname: string, join: (...p: string[]) => string) {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.split(/[\\/]/).includes('..')) return null
  // Pages (no file extension) are the single-page app.
  const last = decoded.split('/').pop() ?? ''
  return last.includes('.') ? join(root, decoded) : join(root, 'index.html')
}

/**
 * The page may talk to its server and to the mail engine on this computer
 * (src/engine.ts), and nothing else (as config/shield.ts for the website).
 * The engine's port is new each time it starts, which can be after the page
 * loaded, so any port on 127.0.0.1 is let through; the engine itself only
 * answers whoever has its token. Styles allow inline ones: Vue sets them,
 * and nothing here can carry a nonce.
 */
export const contentSecurityPolicy = (server: string) =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${server} http://127.0.0.1:*`,
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')

/** Whether `url` is where a social sign-in starts on this app's server. */
export function isSignInUrl(url: unknown, server: string): url is string {
  if (typeof url !== 'string') return false
  try {
    const parsed = new URL(url)
    return parsed.origin === server && /^\/auth\/[a-z]+\/app$/.test(parsed.pathname)
  } catch {
    return false
  }
}

/** The token in a link that brings a sign-in back from the browser, or null. */
export function signInToken(link: string) {
  try {
    const url = new URL(link)
    if (
      url.protocol !== `${LINK_SCHEME}:` ||
      url.host !== 'auth' ||
      url.pathname !== '/app-callback'
    )
      return null
    const token = url.searchParams.get('token') ?? ''
    return /^[\w-]{20,100}$/.test(token) ? token : null
  } catch {
    return null
  }
}
