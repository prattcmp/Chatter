import { defineConfig } from '@adonisjs/static'

/**
 * Configuration options to tweak the static files middleware.
 * The complete set of options are documented on the
 * official documentation website.
 *
 * https://docs.adonisjs.com/guides/basics/static-file-server
 */
const staticServerConfig = defineConfig({
  /**
   * Enable or disable static file serving middleware.
   */
  enabled: true,

  /**
   * URL paths to look up in the "public" directory. Any other request
   * skips the filesystem and goes to your routes. Add the path of each
   * file or folder that you put in the "public" directory.
   */
  prefixes: [
    '/assets',
    '/favicon.ico',
    '/favicon.svg',
    '/apple-touch-icon.png',
    '/safari-pinned-tab.svg',
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable-512.png',
    '/site.webmanifest',
    '/robots.txt',
    // Applies the picked theme before the app paints (index.html).
    '/theme.js',
    // Where an email's HTML is drawn (frontend/mail/lib/mail_frame.ts).
    '/mail-frame.html',
    // Where a provider's sign-in on the website comes back to (frontend/mail/lib/website_mail.ts).
    '/mail-signed-in.html',
    '/mail-signed-in.js',
    // The website's offline copy (built by vite.config.ts).
    '/sw.js',
    // Lato for the pages the server shows itself (services/plain_page.ts).
    '/fonts',
  ],

  /**
   * Only this worker may run WebAssembly (libcurl.js, for Private mailboxes
   * on the website), and it may talk to this server alone. The page's own
   * policy stays as strict as it was (config/shield.ts, spa_middleware.ts).
   */
  headers: (path) =>
    /[/\\]mail_tunnel-[\w-]+\.js$/.test(path)
      ? {
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'",
        }
      : {},

  /**
   * Generate ETag headers for client/proxy caching.
   */
  etag: true,

  /**
   * Include Last-Modified headers for conditional requests.
   */
  lastModified: true,

  /**
   * Policy for files starting with a dot.
   */
  dotFiles: 'ignore',
})

export default staticServerConfig
