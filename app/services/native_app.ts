import type { HttpContext } from '@adonisjs/core/http'
import config from '@adonisjs/core/services/config'
import { isAppOrigin, SESSION_HEADER } from '#services/client_request'

/**
 * The iOS app's WebView appends this to its user agent (mobile/capacitor.config.ts).
 */
const APP_USER_AGENT = /\bChatterApp\/\d+\b/

/**
 * Whether the request comes from the iOS app rather than a browser. Only
 * used for convenience (app-only UI), never as a security check: anyone can
 * send any user agent.
 */
export function isNativeApp(request: HttpContext['request'] | undefined) {
  return APP_USER_AGENT.test(request?.header('user-agent') ?? '')
}

/**
 * Whether the request comes from the iOS or desktop app's bundled frontend:
 * it calls from its own origin and sends its cookies in `X-Chatter-Session`.
 */
export function isBundledApp(request: HttpContext['request']) {
  return isAppOrigin(request.header('origin')) && request.header(SESSION_HEADER) !== undefined
}

/**
 * Whether a sign-in gets a long-lived "stay signed in" token when nobody
 * chose (an older page or app build without the "Keep me signed in" box,
 * see SessionVersionService.wantsRemember): only the iOS and desktop
 * apps' bundled frontend, which calls from its own origin and keeps its
 * cookies in the keychain, sending them in `X-Chatter-Session`.
 *
 * A web page can't send that origin, and can't add the header to a request
 * here without CORS letting it (config/cors.ts allows only the apps' origins),
 * so a browser that only claims the app's user agent gets an ordinary
 * 2-hour session unless its user ticks "Keep me signed in".
 *
 * Older app builds load the website itself instead and only have the user
 * agent to show. `chatter.ios.legacyRememberMe` (IOS_LEGACY_REMEMBER_ME)
 * lets those stay signed in too, for as long as they're still in use, at the
 * cost of the user-agent check being enough again.
 */
export function mayRememberDevice(request: HttpContext['request'] | undefined) {
  if (!request) return false
  if (isBundledApp(request)) return true
  return config.get<boolean>('chatter.ios.legacyRememberMe', false) && isNativeApp(request)
}
