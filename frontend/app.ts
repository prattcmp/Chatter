// Lato, served from the app itself (no third-party font requests).
// Lato has no 500/600 weights; medium renders as 400 and semibold as 700.
import '@fontsource/lato/400.css'
import '@fontsource/lato/400-italic.css'
import '@fontsource/lato/700.css'
import './css/app.css'
import 'vue-sonner/style.css'
import { client } from '~/client'
import { createInertiaApp } from '@inertiajs/vue3'
import { TuyauProvider } from '@adonisjs/inertia/vue'
import { createApp, type DefineComponent, h } from 'vue'
import { resolvePageComponent } from '@adonisjs/inertia/helpers'
import { setUpConnectionErrors } from '~/lib/connection'
import { setUpNativeApp } from '~/lib/native'

const appName = import.meta.env.VITE_APP_NAME || 'Chatter'

createInertiaApp({
  title: (title) => (title ? `${title} - ${appName}` : appName),
  resolve: (name) => {
    return resolvePageComponent(
      `./pages/${name}.vue`,
      import.meta.glob<DefineComponent>('./pages/**/*.vue')
    )
  },
  setup({ el, App, props, plugin }) {
    createApp({ render: () => h(TuyauProvider, { client }, { default: () => h(App, props) }) })
      .use(plugin)
      .mount(el)
  },
  progress: {
    color: '#6A8CFF',
  },
})

setUpConnectionErrors()

// Inside the iOS app: universal links and notification taps.
setUpNativeApp().catch((error) => console.warn('App setup failed', error))
