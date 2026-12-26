import { readFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { wantsHtml } from '#services/client_request'
import { WEBSITE_MAIL } from '#services/mail/website_origins'
import { isServerPage } from '#shared/server_pages'

/**
 * The page is static (no per-request nonce), so scripts and styles may only
 * come from this origin. In development Vite needs inline styles and its
 * HMR socket.
 */
const dev = !app.inProduction
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  dev ? "style-src 'self' 'unsafe-inline'" : "style-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  ['connect-src', "'self'", ...WEBSITE_MAIL, ...(dev ? ['ws:', 'wss:'] : [])].join(' '),
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

let built: string | undefined

/**
 * Serves the single-page app (index.html at the repo root, built into
 * public/) for every page a browser opens, but for the server's own
 * (shared/server_pages.ts). The app then routes on its own
 * and fetches each page's data as JSON from the same URL (see
 * JsonNavigationMiddleware). In development the page goes through Vite.
 */
export default class SpaMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const { request, response } = ctx
    const method = request.method()
    if ((method !== 'GET' && method !== 'HEAD') || !wantsHtml(request)) return next()
    if (isServerPage(request.url())) return next()

    response.header('Content-Security-Policy', CSP)
    response.header('X-Frame-Options', 'DENY')
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('Referrer-Policy', 'same-origin')
    // Always ask: a new deploy changes the asset names inside.
    response.header('Cache-Control', 'no-cache')
    response.header('Content-Type', 'text/html; charset=utf-8')
    response.send(await page(request.url(true)))
  }
}

async function page(url: string) {
  if (dev) {
    const vite = await app.container.make('vite')
    const server = vite.getDevServer()
    const html = await readFile(app.makePath('index.html'), 'utf8')
    return server ? server.transformIndexHtml(url, html) : html
  }
  built ??= await readFile(app.publicPath('index.html'), 'utf8')
  return built
}
