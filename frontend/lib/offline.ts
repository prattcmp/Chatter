/**
 * The website's offline copy: a service worker (built by vite-plugin-pwa,
 * see vite.config.ts) keeps the app's files, so it opens without a
 * connection and shows the chats saved on this device. The iOS app has its
 * files built in and needs none of this.
 */
import { bundled } from '~/lib/http'

export function registerServiceWorker() {
  if (bundled || import.meta.env.DEV || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((error) => console.warn('Offline copy unavailable', error))
  })
}
