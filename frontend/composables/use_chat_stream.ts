/**
 * Realtime events for the signed-in account: only "you have an invitation".
 * Messages arrive over a separate, anonymous stream (see use_chat.ts).
 */
import { watch } from 'vue'
import { Transmit } from '@adonisjs/transmit-client'
import { API_ORIGIN, authHeaders, authHeadersNow, bundled } from '~/lib/http'
import { HeaderEventSource } from '~/lib/header_event_source'
import { appState } from '~/lib/app_state'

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
            new HeaderEventSource(url, authHeaders) as unknown as EventSource,
        }
      : {}),
  })
  return transmit
}

/** The subscription open now, and whose it is. */
let current: { userId: number; stop: () => void } | null = null

/**
 * Subscribes to the signed-in user's channel, once, until they sign out: it
 * stays open while you're in another tab of the app.
 */
export function openChatStream(userId: number, onEvent: (event: ChatEvent) => void) {
  if (current?.userId === userId) return
  current?.stop()
  const subscription = connection().subscription(`users/${userId}`)
  const stopListening = subscription.onMessage((event: ChatEvent) => onEvent(event))
  subscription.create().catch((error: unknown) => console.warn('Realtime connection failed', error))
  current = {
    userId,
    stop: () => {
      stopListening()
      subscription.delete().catch(() => undefined)
    },
  }
}

watch(
  () => appState.user?.id,
  (id) => {
    if (!current || current.userId === id) return
    current.stop()
    current = null
  }
)
