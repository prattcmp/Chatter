/**
 * Checks CHATTER_CAPACITOR_URL and writes www/server.js so the offline page's
 * "Try again" knows where the site lives (the same URL capacitor.config.ts uses).
 * `pnpm mobile:sync` runs this first, so a bad URL stops the sync.
 */
import { writeFileSync } from 'node:fs'

// The repo's .env, as in capacitor.config.ts (shell variables win).
try {
  process.loadEnvFile(new URL('../../.env', import.meta.url))
} catch {
  // No .env: use the shell's variables only.
}

// Plain http only for the dev server on this Mac or the local network. Keep
// in step with LOCAL_HOST in capacitor.config.ts.
const LOCAL_HOST =
  /^(localhost|127\.0\.0\.1|[\w-]+\.local|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/

const url = process.env.CHATTER_CAPACITOR_URL ?? 'https://chatter.example.com'
let parsed
try {
  parsed = new URL(url)
} catch {
  throw new Error(`CHATTER_CAPACITOR_URL isn't a URL: ${url}`)
}
if (parsed.protocol === 'http:') {
  if (!LOCAL_HOST.test(parsed.hostname)) {
    throw new Error(
      'CHATTER_CAPACITOR_URL must be https:// (http:// only for localhost or the local network)'
    )
  }
  console.warn(
    `\n⚠ Local build for ${url}: passkeys, social sign-in, universal links and push need HTTPS on the\n` +
      "  real domain and won't work. Sync again with the https URL before archiving a release.\n"
  )
} else if (parsed.protocol !== 'https:') {
  throw new Error('CHATTER_CAPACITOR_URL must be an https:// URL')
}

writeFileSync(
  new URL('../www/server.js', import.meta.url),
  `window.CHATTER_CAPACITOR_URL = ${JSON.stringify(url)}\n`
)
