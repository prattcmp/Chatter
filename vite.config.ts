import { readFileSync, rmSync } from 'node:fs'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { SERVER_PAGES } from './shared/server_pages.js'

const root = import.meta.dirname

/**
 * Two builds of the same app (index.html at the repo root):
 *
 * - the website (`vite build`, run by `node ace build`): into public/, which
 *   the server serves, with a service worker so it opens offline;
 * - the iOS app (`vite build --mode native`, run by `pnpm mobile:sync`): into
 *   mobile/www, bundled in the app, talking to the server at
 *   CHATTER_CAPACITOR_URL;
 * - the desktop app (`vite build --mode desktop`, run by `pnpm desktop:build`):
 *   into desktop/www, the same way.
 *
 * In development the server runs Vite itself (@adonisjs/vite) and serves
 * index.html through it (SpaMiddleware).
 */
export default defineConfig(({ mode, command }) => {
  const bundled = mode === 'native' || mode === 'desktop'
  const env = { ...loadEnv(mode, root, ''), ...process.env }
  const apiOrigin = bundled ? serverOrigin(env.CHATTER_CAPACITOR_URL) : ''

  return {
    plugins: [
      vue(),
      tailwindcss(),
      ...(command === 'build' ? (bundled ? [bundledApp(apiOrigin, mode, env)] : [website()]) : []),
    ],

    define: {
      'import.meta.env.VITE_API_ORIGIN': JSON.stringify(apiOrigin),
    },

    // Browser tests run in several processes at once (scripts/test.mjs), each with its own.
    cacheDir: process.env.VITE_CACHE_DIR,

    // public/ is served by the server as it is; the web build writes into it.
    publicDir: false,

    // Only the browser bundle: there's no server rendering. (`node ace build`
    // runs Vite's buildApp, which would otherwise try an SSR build too.)
    builder: {
      buildApp: async (builder) => {
        await builder.build(builder.environments.client)
      },
    },

    build: bundled
      ? { outDir: mode === 'desktop' ? 'desktop/www' : 'mobile/www', emptyOutDir: true }
      : { outDir: 'public', emptyOutDir: false },

    resolve: {
      alias: {
        '~/': `${root}/frontend/`,
        '@generated': `${root}/.adonisjs/client/`,
        // Protocol code shared with the server (shared/e2ee).
        '@shared': `${root}/shared`,
      },
    },

    server: {
      watch: {
        ignored: ['**/storage/**', '**/tmp/**', '**/public/**', '**/mobile/**', '**/desktop/**'],
      },
    },
  }
})

/**
 * How the desktop app is registered with Google and Microsoft, to sign in to
 * mailboxes itself (desktop/src/device_mail.ts). None of it is secret, not
 * even Google's "client secret" for desktop apps: every copy has it.
 *
 * One Microsoft registration serves the apps and the server alike (its
 * "Mobile and desktop" platform), so without an id of the apps' own it's the
 * server's. Google's can't be shared: only a Desktop app client signs in here.
 * mobile/capacitor.config.ts does the same for the iPhone.
 */
function desktopMailApps(env: Record<string, string | undefined>) {
  const google = env.CHATTER_DESKTOP_GOOGLE_CLIENT_ID
  const clientSecret = env.CHATTER_DESKTOP_GOOGLE_CLIENT_SECRET
  const microsoft =
    env.CHATTER_APPS_MICROSOFT_CLIENT_ID || env.MICROSOFT_MAIL_CLIENT_ID || env.MICROSOFT_CLIENT_ID
  return {
    ...(google && { google: { clientId: google, ...(clientSecret && { clientSecret }) } }),
    ...(microsoft && { microsoft: { clientId: microsoft } }),
  }
}

/** The server's origin for the apps: https, or a local dev server. */
function serverOrigin(url: string | undefined) {
  if (!url)
    throw new Error('Set CHATTER_CAPACITOR_URL to the server for the iOS and desktop app builds')
  const { origin, protocol, hostname } = new URL(url)
  const local = /^(localhost|127\.0\.0\.1|[\w-]+\.local|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
  if (protocol !== 'https:' && !local.test(hostname)) {
    throw new Error(`CHATTER_CAPACITOR_URL must be https: ${url}`)
  }
  return origin
}

/**
 * The website build: clears the previous one from public/ (it can't empty
 * the folder, which also holds the icons), then writes a service worker
 * that keeps every built file, so the app opens offline.
 */
function website(): Plugin {
  return {
    name: 'chatter:website',
    apply: 'build',
    buildStart() {
      for (const old of ['public/assets', 'public/index.html', 'public/sw.js']) {
        rmSync(`${root}/${old}`, { recursive: true, force: true })
      }
    },
    generateBundle(_options, bundle) {
      // Fetched when first used: the alarm tones are big, and few need the mail tunnel.
      const files = Object.keys(bundle).filter(
        (name) => name !== 'index.html' && !/\.wav$|\/(libcurl|mail_tunnel|NOTICE)-/.test(name)
      )
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: serviceWorker(hash(files.join('|')), files),
      })
    },
  }
}

/**
 * The apps' builds: the iOS app's own Content Security Policy (Capacitor
 * serves the files, so no server sets one; the desktop app sets its own, see
 * desktop/src/main.ts, and needs to know its server), and theme.js and mail-frame.html, which the
 * website gets from public/.
 */
function bundledApp(
  apiOrigin: string,
  mode: string,
  env: Record<string, string | undefined>
): Plugin {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin}`,
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ')
  return {
    name: 'chatter:bundled-app',
    apply: 'build',
    transformIndexHtml(html) {
      if (mode === 'desktop') return html
      return html.replace(
        '<meta charset="utf-8" />',
        `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`
      )
    },
    generateBundle() {
      if (mode === 'desktop') {
        this.emitFile({
          type: 'asset',
          fileName: 'desktop.json',
          source: JSON.stringify({ server: apiOrigin, mail: desktopMailApps(env) }),
        })
      }
      for (const fileName of ['theme.js', 'mail-frame.html']) {
        this.emitFile({
          type: 'asset',
          fileName,
          source: readFileSync(`${root}/public/${fileName}`, 'utf8'),
        })
      }
    },
  }
}

function hash(text: string) {
  let value = 0
  for (let i = 0; i < text.length; i++) value = (Math.imul(31, value) + text.charCodeAt(i)) | 0
  return (value >>> 0).toString(36)
}

/**
 * Keeps this build's files and the app page. Pages come from the network
 * when it answers (so a deploy shows at once) and from the copy when it
 * doesn't; built files never change, so they come from the copy. The
 * server's data, the event stream and the anonymous gateway are never touched.
 */
function serviceWorker(version: string, files: string[]) {
  const precache = ['/theme.js', '/mail-frame.html', ...files.map((file) => `/${file}`)]
  return `// Generated by vite.config.ts: the website's offline copy of the app.
const CACHE = 'chatter-${version}'
const FILES = ${JSON.stringify(precache)}
const SERVER_PAGES = ${String(SERVER_PAGES)}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all([
        cache.addAll(FILES),
        // The app page itself, as a browser asks for it.
        fetch('/chats', { headers: { Accept: 'text/html' } }).then((page) => cache.put('/', page)),
      ])
    )
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== location.origin) return

  if (request.mode === 'navigate') {
    if (SERVER_PAGES.test(url.pathname)) return
    event.respondWith(
      fetch(request).catch(() =>
        caches.match('/', { cacheName: CACHE }).then((page) => page || Response.error())
      )
    )
    return
  }

  if (FILES.includes(url.pathname)) {
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then((hit) => hit || fetch(request)))
  }
})
`
}
