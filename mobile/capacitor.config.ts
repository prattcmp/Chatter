import { resolve } from 'node:path'
import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Chatter's iOS app is a native shell around the live site. Inertia gets every
 * page from the server, so the WebView loads the real HTTPS origin
 * (`server.url`) rather than bundled files. Cookies, CSRF, the CSP, Transmit
 * and the IndexedDB keystore all work because everything stays same-origin.
 *
 * Set CHATTER_CAPACITOR_URL in the repo's .env (or the shell, which wins)
 * before `pnpm mobile:sync`. http://localhost:3333 (or a LAN address) works
 * for a local build; passkeys, social sign-in, universal links and push need
 * HTTPS on the real domain (or an HTTPS tunnel whose host is in the
 * entitlements and WKAppBoundDomains).
 */
// The Capacitor CLI always runs from mobile/, so the repo's .env is one up.
try {
  process.loadEnvFile(resolve(process.cwd(), '../.env'))
} catch {
  // No .env (e.g. CI): use the shell's variables only.
}

const url = process.env.CHATTER_CAPACITOR_URL ?? 'https://chatter.example.com'

// A local build talks plain http to the dev server. scripts/write_offline_config.mjs
// (run first by `pnpm mobile:sync`) refuses http for any other host; keep
// LOCAL_HOST in step with it.
const LOCAL_HOST =
  /^(localhost|127\.0\.0\.1|[\w-]+\.local|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/
const { protocol, hostname } = new URL(url)
const local = protocol === 'http:' && LOCAL_HOST.test(hostname)

const config: CapacitorConfig = {
  // The same IOS_BUNDLE_ID the server publishes in apple-app-site-association.
  appId: process.env.IOS_BUNDLE_ID || 'com.example.chatter',
  appName: 'Chatter',
  // Only the offline page lives in the app; it's shown when the site can't load.
  webDir: 'www',
  server: {
    url,
    cleartext: local,
    errorPath: 'index.html',
  },
  ios: {
    path: 'ios',
    // The server recognizes the app by this (see app/services/native_app.ts).
    appendUserAgent: 'ChatterApp/1',
    // Pages may only navigate within WKAppBoundDomains (Info.plist). Off for a
    // local build, so the plist can list only the real domain.
    limitsNavigationsToAppBoundDomains: !local,
    contentInset: 'never',
  },
  experimental: {
    ios: {
      // The app targets iOS 18 (passkey PRF in WKWebView); .v18 needs tools 6.0.
      spm: { swiftToolsVersion: '6.0' },
    },
  },
  plugins: {
    PushNotifications: {
      // None while the app is open: messages already show up in it.
      presentationOptions: [],
    },
  },
}

export default config
