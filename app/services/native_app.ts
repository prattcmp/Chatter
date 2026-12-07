import type { HttpContext } from '@adonisjs/core/http'

/**
 * The iOS app's WebView appends this to its user agent (mobile/capacitor.config.ts).
 */
const APP_USER_AGENT = /\bChatterApp\/\d+\b/

/**
 * Whether the request comes from the iOS app rather than a browser. Only
 * used for convenience (longer sign-ins, app-only UI), never as a security
 * check: anyone can send any user agent.
 */
export function isNativeApp(request: HttpContext['request'] | undefined) {
  return APP_USER_AGENT.test(request?.header('user-agent') ?? '')
}
