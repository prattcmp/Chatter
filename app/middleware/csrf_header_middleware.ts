import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import encryption from '@adonisjs/core/services/encryption'
import { CSRF_HEADER, SESSION_HEADER } from '#services/client_request'

/** The cookie Shield used to set, readable by scripts (now off in config/shield.ts). */
const LEGACY_COOKIE = 'XSRF-TOKEN'

/**
 * Gives the app its CSRF token without a cookie that scripts can read.
 *
 * Shield makes a fresh token for every request (`request.csrfToken`) and
 * checks the one sent back. This middleware runs just before Shield and:
 *
 * - After the request, sends that token in `X-Chatter-Csrf`. The app keeps
 *   it in memory and sends it back as `X-CSRF-Token`. Other sites can't
 *   read the header: CORS only exposes it to the iOS app's own origin.
 * - Still accepts `X-XSRF-TOKEN` (the encrypted cookie's value) from older
 *   clients, such as iOS app builds already installed and tabs open from
 *   before this change, by passing its token to Shield as `X-CSRF-Token`.
 * - Keeps putting XSRF-TOKEN into the iOS app's session jar, where those
 *   older builds look for it. The jar never reaches a browser: it travels
 *   in `X-Chatter-Session` (see SessionHeaderMiddleware).
 * - Clears a browser's leftover XSRF-TOKEN cookie.
 *
 * Shield's errors (a bad token) are answered inside the pipeline, so the
 * code after `next()` runs for those responses too: a 403 still carries a
 * fresh token for the app to retry with.
 */
export default class CsrfHeaderMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const { request, response } = ctx
    const jarClient = request.header(SESSION_HEADER) !== undefined

    if (!request.header('x-csrf-token')) {
      const token = legacyToken(request.header('x-xsrf-token'))
      if (token) request.request.headers['x-csrf-token'] = token
    }

    await next()

    const token = request.csrfToken
    if (!token) return
    response.header(CSRF_HEADER, token)
    if (jarClient) response.encryptedCookie(LEGACY_COOKIE, token)
    else if (request.cookiesList()[LEGACY_COOKIE] !== undefined) response.clearCookie(LEGACY_COOKIE)
  }
}

/** The token inside an older client's X-XSRF-TOKEN header, decrypted as Shield did. */
function legacyToken(header: string | undefined) {
  if (!header) return null
  try {
    return encryption.decrypt<string>(decodeURIComponent(header).slice(2), LEGACY_COOKIE)
  } catch {
    return null
  }
}
