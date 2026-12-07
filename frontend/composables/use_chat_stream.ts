/**
 * Realtime events for the signed-in account: only "you have an invitation".
 * Messages arrive over a separate, anonymous stream (see use_chat.ts).
 */
import { onBeforeUnmount } from 'vue'
import { Transmit } from '@adonisjs/transmit-client'
import { xsrfToken } from '~/lib/e2ee/api'

export type ChatEvent = { type: 'invitation' }

let transmit: Transmit | null = null

function connection() {
  transmit ??= new Transmit({
    baseUrl: window.location.origin,
    beforeSubscribe: (request: Request) => {
      const token = xsrfToken()
      if (token) request.headers.set('X-XSRF-TOKEN', token)
    },
    beforeUnsubscribe: (request: Request) => {
      const token = xsrfToken()
      if (token) request.headers.set('X-XSRF-TOKEN', token)
    },
  })
  return transmit
}

/** Subscribes to the signed-in user's channel for this component's lifetime. */
export function useChatStream(userId: number, onEvent: (event: ChatEvent) => void) {
  const subscription = connection().subscription(`users/${userId}`)
  const stop = subscription.onMessage((event: ChatEvent) => onEvent(event))
  subscription.create().catch((error: unknown) => console.warn('Realtime connection failed', error))

  onBeforeUnmount(() => {
    stop()
    subscription.delete().catch(() => undefined)
  })
}
