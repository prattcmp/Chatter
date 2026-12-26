import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/shield'
import { WEBSITE_MAIL } from '#services/mail/website_origins'
import { isLocalMailRequest } from '#services/local_mail_requests'

/**
 * Outside production (dev and tests) Vite injects CSS as inline <style> tags
 * and hot-reloads over a WebSocket, so those need allowing. Production builds
 * are plain same-origin .js/.css files and get the strict policy.
 */
const relaxedForVite = !app.inProduction

const shieldConfig = defineConfig({
  /**
   * Content-Security-Policy: a second line of defense against injected
   * scripts. Only same-origin scripts and styles run; inline scripts need
   * the per-request nonce (`cspNonce` in Edge views).
   *
   * Adding a third-party script, font or API later? Add its origin to the
   * matching directive below (e.g. scriptSrc for a CDN script, connectSrc
   * for an API called from the browser).
   */
  csp: {
    /**
     * Enable the Content-Security-Policy header.
     */
    enabled: true,

    /**
     * Per-resource CSP directives.
     */
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", '@nonce'],
      // A nonce here would make browsers ignore 'unsafe-inline', so it's either/or.
      styleSrc: relaxedForVite ? ["'self'", "'unsafe-inline'"] : ["'self'", '@nonce'],
      // blob: shows images decrypted in the page; they never come from elsewhere.
      imgSrc: ["'self'", 'data:', 'blob:'],
      // Videos too, played from the bytes decrypted in the page.
      mediaSrc: ["'self'", 'blob:'],
      fontSrc: ["'self'", 'data:'],
      // Gmail and Microsoft 365: the page fetches Private mailboxes itself (website_mail.ts).
      connectSrc: ["'self'", ...WEBSITE_MAIL, ...(relaxedForVite ? ['ws:', 'wss:'] : [])],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      // Nobody can frame the app (clickjacking).
      frameAncestors: ["'none'"],
    },

    /**
     * Report violations without blocking resources.
     */
    reportOnly: false,
  },

  /**
   * Configure CSRF protection options. Refer documentation
   * to learn more.
   */
  csrf: {
    /**
     * Enable CSRF token verification for state-changing requests.
     */
    enabled: true,

    /**
     * Route patterns to exclude from CSRF checks.
     * Useful for external webhooks or API endpoints.
     */
    exceptRoutes: (ctx) =>
      ctx.route?.pattern === '/invites/stop/:key/one-click' ||
      // A device bringing in mail: by its own key in a header, never by a cookie.
      Boolean(ctx.route?.name?.startsWith('mail.courier.')) ||
      // The desktop app's mail engine: its token can't be forged into a request.
      isLocalMailRequest(ctx.request.request),

    /**
     * No XSRF-TOKEN cookie: Shield always sets it readable by scripts, so an
     * injected script could lift it. The app gets the token in a response
     * header instead and sends it back as X-CSRF-Token (see
     * CsrfHeaderMiddleware, which also still accepts older clients').
     */
    enableXsrfCookie: false,

    /**
     * HTTP methods protected by CSRF validation.
     */
    methods: ['POST', 'PUT', 'PATCH', 'DELETE'],
  },

  /**
   * Control how your website should be embedded inside
   * iframes.
   */
  xFrame: {
    /**
     * Enable the X-Frame-Options header.
     */
    enabled: true,

    /**
     * Block all framing attempts. Default value is DENY.
     */
    action: 'DENY',
  },

  /**
   * Force browser to always use HTTPS.
   */
  hsts: {
    /**
     * Enable the Strict-Transport-Security header.
     */
    enabled: true,

    /**
     * HSTS policy duration remembered by browsers.
     */
    maxAge: '1 year',

    /**
     * Every subdomain must serve HTTPS (see security_headers_middleware.ts).
     */
    includeSubDomains: true,
  },

  /**
   * Disable browsers from sniffing content types and rely only
   * on the response content-type header.
   */
  contentTypeSniffing: {
    /**
     * Enable X-Content-Type-Options: nosniff.
     */
    enabled: true,
  },
})

export default shieldConfig
