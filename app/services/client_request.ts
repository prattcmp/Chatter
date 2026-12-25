import type { HttpContext } from '@adonisjs/core/http'

/**
 * How the single-page app (frontend/) talks to the server. Pages and forms
 * keep their URLs: a browser navigation (Accept: text/html) gets the app's
 * index.html, and the app's own fetches (Accept: application/json) get the
 * page's data or the form's outcome as JSON. See JsonNavigationMiddleware
 * and SpaMiddleware.
 */

/** Response header naming the client route to go to next. */
export const NEXT_HEADER = 'x-chatter-next'

/** Request header with the app's current path (what "back" means). */
export const PAGE_HEADER = 'x-chatter-page'

/**
 * Request and response header carrying the iOS app's session cookies, which
 * it can't hold as cookies from its bundled origin (see SessionHeaderMiddleware).
 */
export const SESSION_HEADER = 'x-chatter-session'

/**
 * Response header with a fresh CSRF token for the app to send back as
 * X-CSRF-Token (see CsrfHeaderMiddleware). It replaces the XSRF-TOKEN
 * cookie, which scripts on the page had to be able to read.
 */
export const CSRF_HEADER = 'x-chatter-csrf'

/**
 * The iOS app's origin: it runs a bundled copy of the frontend, served by
 * Capacitor, so its requests here are cross-origin (see config/cors.ts).
 */
export const NATIVE_ORIGIN = 'capacitor://localhost'

/** The desktop app's, for the same reason (desktop/src/paths.ts). */
export const DESKTOP_ORIGIN = 'app://chatter'

/** Origins only an installed app can have: no web page can send them. */
export const APP_ORIGINS = [NATIVE_ORIGIN, DESKTOP_ORIGIN]

export const isAppOrigin = (origin: string | undefined): origin is string =>
  origin !== undefined && APP_ORIGINS.includes(origin)

type Request = HttpContext['request']

/** The app asking for JSON (its fetches always say so). */
export function wantsJson(request: Request) {
  const accept = request.header('accept') ?? ''
  return accept.includes('application/json') && !accept.includes('text/html')
}

/** A browser loading a page: it lists text/html in Accept. */
export function wantsHtml(request: Request) {
  return (request.header('accept') ?? '').includes('text/html')
}

/**
 * The page showing newly made 2FA recovery codes. It has no URL of its own
 * on the server: the codes exist only in the response that made them.
 */
export const RECOVERY_CODES_PAGE = '/settings/security/recovery-codes'

/**
 * Answers with data for a page the app should go to next (the codes above),
 * rather than for the page it's on.
 */
export function showPage<T extends object>(
  response: HttpContext['response'],
  path: string,
  props: T
) {
  response.header(NEXT_HEADER, path)
  return props
}
