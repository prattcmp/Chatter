/**
 * Toasts the server asks for ("Password changed", "That code has expired"),
 * from a form's reply or a page load. components/flash_toasts.vue shows them.
 */
import { ref } from 'vue'
import type { Flash } from '~/lib/http'

/** The latest message; each new one replaces the object, so watchers fire. */
export const flash = ref<Flash>({})

export function showFlash(value: Flash | null | undefined) {
  if (value && (value.success || value.error)) flash.value = { ...value }
}
