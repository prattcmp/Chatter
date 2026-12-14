import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/**
 * One year, for this host and every subdomain. Every subdomain must serve
 * HTTPS before this ships: browsers will refuse plain HTTP on all of them.
 */
export const HSTS = 'max-age=31536000; includeSubDomains'

/**
 * Browser features the app never uses, turned off so injected content
 * can't ask for them either. Clipboard writes and passkeys stay allowed.
 */
export const PERMISSIONS_POLICY = [
  'camera=()',
  'microphone=()',
  'geolocation=()',
  'payment=()',
  'usb=()',
  'serial=()',
  'bluetooth=()',
  'hid=()',
  'display-capture=()',
].join(', ')

/**
 * Headers every response gets, JSON, files and /m/* included. Later
 * middleware can still replace them (the /m/* gateway sends no referrer
 * at all, for instance).
 */
export default class SecurityHeadersMiddleware {
  async handle({ response }: HttpContext, next: NextFn) {
    response.header('Referrer-Policy', 'same-origin')
    response.header('Permissions-Policy', PERMISSIONS_POLICY)
    response.header('X-Content-Type-Options', 'nosniff')
    if (app.inProduction) response.header('Strict-Transport-Security', HSTS)
    return next()
  }
}
