import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { SESSION_HEADER } from '#services/client_request'

/** Cookies the jar holds at most, and the longest value kept. */
const MAX_COOKIES = 20
const MAX_VALUE = 4096
const COOKIE_NAME = /^[\w!#$%&'*+.^`|~-]+$/

/**
 * The iOS app runs its bundled copy of the frontend (so it opens offline),
 * which puts it on capacitor://localhost: cookies for this server would be
 * third-party there and never stick. Instead the app keeps its cookies (the
 * session, remember-me and XSRF token) as a small JSON jar in the Keychain
 * and sends it in `X-Chatter-Session`. This middleware turns that jar into
 * the request's Cookie header, and the response's Set-Cookie headers back
 * into an updated jar, so sessions, sign-in steps, CSRF, "confirm it's you"
 * and signing out everywhere work exactly as they do for the website.
 *
 * Only used when the header is present, and then it replaces any cookies
 * the request has. The anonymous gateway (/m/*) answers before this runs
 * and never sees the jar.
 */
export default class SessionHeaderMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const raw = ctx.request.header(SESSION_HEADER)
    if (raw === undefined) return next()

    // The jar stands in for cookies entirely: any the request has are ignored.
    const jar = parseJar(raw)
    const cookie = Object.entries(jar)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ')
    if (cookie) ctx.request.request.headers.cookie = cookie
    else delete ctx.request.request.headers.cookie

    await next()

    // A stream (the realtime connection's server-sent events) sent its headers
    // when it opened, so there's no jar to hand back: the app keeps its own.
    if (ctx.response.response.headersSent) return

    const setCookie = ctx.response.getHeader('set-cookie')
    const lines = setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie]
    for (const line of lines.map(String)) {
      const parsed = parseSetCookie(line)
      if (!parsed) continue
      if (parsed.expired) delete jar[parsed.name]
      else jar[parsed.name] = parsed.value
    }
    ctx.response.removeHeader('set-cookie')
    ctx.response.header(SESSION_HEADER, JSON.stringify(jar))
  }
}

/** The jar the app sent, ignoring anything malformed or oversized. */
function parseJar(raw: string): Record<string, string> {
  let value: unknown
  try {
    value = JSON.parse(raw || '{}')
  } catch {
    return {}
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const jar: Record<string, string> = {}
  for (const [name, cookie] of Object.entries(value).slice(0, MAX_COOKIES)) {
    if (!COOKIE_NAME.test(name) || typeof cookie !== 'string') continue
    if (cookie.length > MAX_VALUE || /[;\r\n]/.test(cookie)) continue
    jar[name] = cookie
  }
  return jar
}

/** Name and value of one Set-Cookie line, and whether it deletes the cookie. */
function parseSetCookie(line: string) {
  const [pair, ...attributes] = line.split(';')
  const separator = pair.indexOf('=')
  if (separator < 1) return null
  const name = pair.slice(0, separator).trim()
  const value = pair.slice(separator + 1).trim()
  if (!COOKIE_NAME.test(name)) return null

  let expired = value === ''
  for (const attribute of attributes) {
    const [key, ...rest] = attribute.trim().split('=')
    const setting = rest.join('=')
    if (/^max-age$/i.test(key) && Number(setting) <= 0) expired = true
    if (/^expires$/i.test(key) && Date.parse(setting) <= Date.now()) expired = true
  }
  return { name, value, expired }
}
