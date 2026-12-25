import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/cors'
import { CSRF_HEADER, NATIVE_ORIGIN, NEXT_HEADER, SESSION_HEADER } from '#services/client_request'

/**
 * Configuration options to tweak the CORS policy. The following
 * options are documented on the official documentation website.
 *
 * https://docs.adonisjs.com/guides/security/cors
 */
const corsConfig = defineConfig({
  /**
   * Enable or disable CORS handling globally.
   */
  enabled: true,

  /**
   * In development, allow every origin to simplify local front/backend setup.
   * In production, only the iOS app, which runs its bundled frontend from
   * its own origin. It sends no cookies (its session travels in a header,
   * see SessionHeaderMiddleware), so no other site gains anything here.
   */
  origin: app.inDev ? true : [NATIVE_ORIGIN],

  /**
   * HTTP methods accepted for cross-origin requests.
   */
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],

  /**
   * Reflect request headers by default. Use a string array to restrict
   * allowed headers.
   */
  headers: true,

  /**
   * Response headers exposed to the browser.
   */
  exposeHeaders: [NEXT_HEADER, SESSION_HEADER, CSRF_HEADER, 'retry-after'],

  /**
   * Allow cookies/authorization headers on cross-origin requests.
   */
  credentials: true,

  /**
   * Cache CORS preflight response for N seconds.
   */
  maxAge: 90,
})

export default corsConfig
