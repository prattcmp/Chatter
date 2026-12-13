/**
 * Realtime events for the signed-in account: only "you have an invitation".
 * Messages arrive over a separate, anonymous stream (see use_chat.ts).
 */
import { onBeforeUnmount } from 'vue'
import { Transmit } from '@adonisjs/transmit-client'
import { API_ORIGIN, authHeadersNow, bundled } from '~/lib/http'
import { HeaderEventSource } from '~/lib/header_event_source'

export type ChatEvent = { type: 'invitation' }

let transmit: Transmit | null = null

function withAuth(request: Request) {
  for (const [name, value] of Object.entries(authHeadersNow())) request.headers.set(name, value)
}

function connection() {
  transmit ??= new Transmit({
    baseUrl: API_ORIGIN || window.location.origin,
    beforeSubscribe: withAuth,
    beforeUnsubscribe: withAuth,
    // The iOS app's session is a header, which EventSource can't send.
    ...(bundled
      ? {
          eventSourceFactory: (url: string | URL) =>
            new HeaderEventSource(url, authHeadersNow) as unknown as EventSource,
        }
      : {}),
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
