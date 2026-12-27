import { resolve } from 'node:path'
import type { CapacitorConfig } from '@capacitor/cli'

/**
 * Chatter's iOS app: a native shell around a bundled copy of the frontend
 * (`vite build --mode native`, into mobile/www), so it opens offline. The
 * page runs on capacitor://localhost and talks to the server at
 * CHATTER_CAPACITOR_URL: its session travels in a header kept in the
 * Keychain (see frontend/lib/http.ts), and the server allows this origin
 * through CORS.
 *
 * Set CHATTER_CAPACITOR_URL in the repo's .env (or the shell, which wins)
 * before `pnpm mobile:sync`. http://localhost:3333 (or a LAN address) works
 * for a local build; passkeys, social sign-in, universal links and push need
 * HTTPS on the real domain (its host in the entitlements' associated domains).
 */
// The Capacitor CLI always runs from mobile/, so the repo's .env is one up.
try {
  process.loadEnvFile(resolve(process.cwd(), '../.env'))
} catch {
  // No .env (e.g. CI): use the shell's variables only.
}

const server = new URL(process.env.CHATTER_CAPACITOR_URL ?? 'https://chatter.example.com').origin

const config: CapacitorConfig = {
  // The same IOS_BUNDLE_ID the server publishes in apple-app-site-association.
  appId: process.env.IOS_BUNDLE_ID || 'com.example.chatter',
  appName: 'Chatter',
  // The bundled frontend (vite.config.ts writes it here).
  webDir: 'www',
  ios: {
    path: 'ios',
    // The server recognizes the app by this (see app/services/native_app.ts).
    appendUserAgent: 'ChatterApp/1',
    // Pages may only navigate within WKAppBoundDomains (Info.plist), which
    // lists localhost (the bundled page) and the server's domain.
    limitsNavigationsToAppBoundDomains: true,
    contentInset: 'never',
  },
  experimental: {
    ios: {
      // The app targets iOS 18 (passkey PRF); .v18 needs tools 6.0.
      spm: { swiftToolsVersion: '6.0' },
    },
  },
  plugins: {
    PushNotifications: {
      // None while the app is open: messages already show up in it.
      presentationOptions: [],
    },
    // Social sign-in and passkeys may only use this server (CapacitorView.swift).
    WebAuthSession: { server },
    Passkey: { server },
    // Where mail is fetched from while the app is closed (MailInBackground.swift).
    ReadyMail: { server },
    // How the app is registered with Google and Microsoft, for mailboxes the
    // phone signs in to itself (MailEngine.swift). Client IDs aren't secrets.
    // Microsoft's is the server's unless the apps have their own (one
    // registration serves both); Google's has to be an iOS client.
    MailEngine: {
      server,
      google: process.env.CHATTER_IOS_GOOGLE_CLIENT_ID ?? '',
      microsoft:
        process.env.CHATTER_APPS_MICROSOFT_CLIENT_ID ||
        process.env.MICROSOFT_MAIL_CLIENT_ID ||
        process.env.MICROSOFT_CLIENT_ID ||
        '',
    },
  },
}

export default config
