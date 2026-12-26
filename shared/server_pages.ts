/**
 * Addresses the server itself answers when a browser opens them: OAuth hops,
 * the operator's legal pages, the iOS app's domain file, health checks, the
 * event stream, the anonymous gateway, and data and files under /api. Every
 * other page is the app's (app/middleware/spa_middleware.ts), and the
 * website's service worker leaves these alone too (vite.config.ts).
 *
 * A new route that a browser opens and the server answers must be added
 * here, or people get the app's "Not found" page instead.
 */
export const SERVER_PAGES =
  /^\/(auth\/[^/]+\/(redirect|callback|app)|auth\/app-callback|mail\/oauth\/[^/]+\/(go|callback)|terms|privacy|health)$|^\/(\.well-known|__transmit|m|api)\//

export const isServerPage = (path: string) => SERVER_PAGES.test(path)
