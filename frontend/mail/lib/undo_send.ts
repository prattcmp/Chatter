/**
 * Undo send: how many seconds a sent message waits (in Scheduled) before it
 * goes, so it can be called back. Chosen per device, like Gmail's setting;
 * 0 sends at once.
 */
import { ref } from 'vue'

const KEY = 'chatter.mail.undoSeconds'
export const UNDO_CHOICES = [0, 5, 10, 20, 30] as const

function saved() {
  try {
    const value = localStorage.getItem(KEY)
    if (value === null) return 5
    const seconds = Number(value)
    return (UNDO_CHOICES as readonly number[]).includes(seconds) ? seconds : 5
  } catch {
    return 5
  }
}

export const undoSeconds = ref<number>(saved())

export function setUndoSeconds(seconds: number) {
  undoSeconds.value = seconds
  try {
    localStorage.setItem(KEY, String(seconds))
  } catch {
    // Not remembered on this device.
  }
}
