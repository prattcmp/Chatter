/**
 * Page visits and forms that fail because the server is down (5xx) or can't
 * be reached: stay on the current page and say so. Inertia would otherwise
 * cover the app with the error page, which can't be closed on a phone.
 */
import { router } from '@inertiajs/vue3'
import { toast } from 'vue-sonner'
import { SERVER_TROUBLE, UNREACHABLE } from '~/lib/e2ee/api'

export function setUpConnectionErrors() {
  router.on('httpException', (event) => {
    const { status } = event.detail.response
    // In development, a 500 shows the stack trace.
    if (status < 500 || (import.meta.env.DEV && status === 500)) return
    event.preventDefault()
    toast.error(SERVER_TROUBLE, { id: 'connection' })
  })
  router.on('networkError', (event) => {
    event.preventDefault()
    console.warn('Visit failed', event.detail.error)
    toast.error(UNREACHABLE, { id: 'connection' })
  })
}
