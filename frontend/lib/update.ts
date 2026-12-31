/**
 * A newer version of the desktop app (desktop/src/updates.ts finds it), for
 * the banner at the top (components/update_banner.vue). Closing the banner
 * is remembered for that version: the next one shows it again.
 */
import { computed, ref, shallowRef } from 'vue'

const CLOSED_KEY = 'chatter.update.closed'

/** What the desktop app found last, or null. Set by setUpDesktopApp. */
export const update = shallowRef<{ version: string; url: string } | null>(null)

function savedClosed() {
  try {
    return localStorage.getItem(CLOSED_KEY)
  } catch {
    return null
  }
}

/** The version whose banner was closed on this computer. */
const closed = ref(savedClosed())

/** The update to show: none when its banner was closed. */
export const shownUpdate = computed(() =>
  update.value?.version === closed.value ? null : update.value
)

export function closeUpdate() {
  if (!update.value) return
  closed.value = update.value.version
  try {
    localStorage.setItem(CLOSED_KEY, closed.value)
  } catch {
    // Storage unavailable: closed until the app is opened again.
  }
}
