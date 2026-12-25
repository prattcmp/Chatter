/**
 * Swiping a message in the list with a finger, as in Apple Mail, Gmail and
 * Spark: what a swipe to the left and to the right does is chosen per
 * device (Settings → Swipe actions).
 */
import { ref } from 'vue'

export type SwipeAction = 'archive' | 'trash' | 'read' | 'flag' | 'none'

export const SWIPE_ACTIONS: { value: SwipeAction; label: string }[] = [
  { value: 'archive', label: 'Archive' },
  { value: 'trash', label: 'Delete' },
  { value: 'read', label: 'Mark as read or unread' },
  { value: 'flag', label: 'Flag or unflag' },
  { value: 'none', label: 'Nothing' },
]

const KEY = 'chatter.mail.swipe'
const DEFAULTS = { left: 'archive' as SwipeAction, right: 'read' as SwipeAction }

function saved() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    const ok = (v: unknown): v is SwipeAction => SWIPE_ACTIONS.some((a) => a.value === v)
    return {
      left: ok(value.left) ? value.left : DEFAULTS.left,
      right: ok(value.right) ? value.right : DEFAULTS.right,
    }
  } catch {
    return { ...DEFAULTS }
  }
}

export const swipeActions = ref(saved())

export function setSwipeAction(side: 'left' | 'right', action: SwipeAction) {
  swipeActions.value = { ...swipeActions.value, [side]: action }
  try {
    localStorage.setItem(KEY, JSON.stringify(swipeActions.value))
  } catch {
    // Not remembered on this device.
  }
}

/** A touch screen (a phone, a tablet, a touch laptop). */
export const swipeOnThisDevice =
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window)

/** How far a finger has to go for the swipe to count (px). */
export const SWIPE_DISTANCE = 80
