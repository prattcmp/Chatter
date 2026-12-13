// Lato, served from the app itself (no third-party font requests).
// Lato has no 500/600 weights; medium renders as 400 and semibold as 700.
import '@fontsource/lato/400.css'
import '@fontsource/lato/400-italic.css'
import '@fontsource/lato/700.css'
import './css/app.css'
import 'vue-sonner/style.css'
import { createApp } from 'vue'
import AppShell from '~/app_shell'
import { router } from '~/router'
import { bundled } from '~/lib/http'
import { loadSessionJar } from '~/lib/session_jar'
import { setUpNativeApp } from '~/lib/native'
import { registerServiceWorker } from '~/lib/offline'

async function start() {
  // The iOS app's session comes from the Keychain before the first request.
  if (bundled) await loadSessionJar()
  createApp(AppShell).use(router).mount('#app')
  await router.isReady()
}

// Inside the iOS app: universal links, notification taps and shares. Only
// once the first page is up: what launched the app may visit another.
start()
  .then(setUpNativeApp)
  .catch((error) => console.warn('App setup failed', error))

// On the website: keep a copy of the app so it opens offline.
registerServiceWorker()
