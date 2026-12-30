// Lato, served from the app itself (no third-party font requests).
// Lato has no 500/600 weights; medium renders as 400 and semibold as 700.
import '@fontsource/lato/400.css'
import '@fontsource/lato/400-italic.css'
import '@fontsource/lato/700.css'
import './css/app.css'
import 'vue-sonner/style.css'
import { createApp } from 'vue'
import AppShell from '~/app_shell'
import { router, saveOfflinePages } from '~/router'
import { bundled } from '~/lib/http'
import { loadSessionJar } from '~/lib/session_jar'
import { setUpNativeApp } from '~/lib/native'
import { setUpDesktopApp } from '~/lib/desktop'
import { registerServiceWorker } from '~/lib/offline'
import { watchKeyboard } from '~/lib/keyboard'
import { applySavedTextSize } from '~/lib/text_size'
import { applySavedAppearance } from '~/lib/appearance'

/** After the first page, before Settings copies are fetched in the background. */
const OFFLINE_COPY_DELAY_MS = 3000

// Before anything is drawn: the text size and appearance picked on this device.
applySavedTextSize()
applySavedAppearance()

async function start() {
  // The apps' session comes from the keychain before the first request (which
  // asks for it again if it couldn't be read yet).
  if (bundled) await loadSessionJar().catch(() => undefined)
  createApp(AppShell).use(router).mount('#app')
  await router.isReady()
}

// Lets the message bar drop its home-indicator padding while typing.
watchKeyboard()

const started = start()

// Inside the iOS app: universal links, notification taps and shares. Only
// once the first page is up: what launched the app may visit another.
started.then(setUpNativeApp).catch((error) => console.warn('App setup failed', error))
started.then(setUpDesktopApp).catch((error) => console.warn('App setup failed', error))

// Once things settle, keep a copy of Settings so it opens offline too.
void started.then(() => setTimeout(() => void saveOfflinePages(), OFFLINE_COPY_DELAY_MS))

// On the website: keep a copy of the app so it opens offline.
registerServiceWorker()
