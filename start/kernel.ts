/*
|--------------------------------------------------------------------------
| HTTP kernel file
|--------------------------------------------------------------------------
|
| The HTTP kernel file is used to register the middleware with the server
| or the router.
|
*/

import router from '@adonisjs/core/services/router'
import server from '@adonisjs/core/services/server'

server.errorHandler(() => import('#exceptions/handler'))

server.use([
  // Local mail mode only (the desktop app's mail engine): the Email tab's data, for its token.
  () => import('#middleware/local_mail_gate_middleware'),
  // Referrer, permissions and HSTS headers for every response, /m/* included.
  () => import('#middleware/security_headers_middleware'),
  // Then: it answers /m/* itself, so nothing below ever sees those requests.
  () => import('#middleware/anonymous_gateway_middleware'),
  () => import('#middleware/container_bindings_middleware'),
  () => import('@adonisjs/static/static_middleware'),
  () => import('@adonisjs/cors/cors_middleware'),
  // The iOS app's cookies travel in a header (it runs from its own origin).
  () => import('#middleware/session_header_middleware'),
  // Development only: serves the frontend's modules and HMR.
  () => import('@adonisjs/vite/vite_middleware'),
  // After static/Vite so asset and HMR requests aren't logged.
  () => import('#middleware/request_logger_middleware'),
  // A browser opening any app page gets index.html; the app fetches the rest.
  () => import('#middleware/spa_middleware'),
])

router.use([
  () => import('@adonisjs/core/bodyparser_middleware'),
  () => import('@adonisjs/session/session_middleware'),
  // Redirects and flashed messages as JSON for the app (inside the session).
  () => import('#middleware/json_navigation_middleware'),
  // Hands the app its CSRF token in a header (around Shield, which checks it).
  () => import('#middleware/csrf_header_middleware'),
  () => import('@adonisjs/shield/shield_middleware'),
  () => import('@adonisjs/auth/initialize_auth_middleware'),
  () => import('#middleware/silent_auth_middleware'),
])

export const middleware = router.named({
  guest: () => import('#middleware/guest_middleware'),
  auth: () => import('#middleware/auth_middleware'),
  authEnabled: () => import('#middleware/auth_enabled_middleware'),
  recentlyConfirmed: () => import('#middleware/recently_confirmed_middleware'),
  smsEnabled: () => import('#middleware/sms_enabled_middleware'),
})
