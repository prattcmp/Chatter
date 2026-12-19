import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** How far the finger moves before the swipe counts as one direction or the other. */
const SLOP_PX = 10

/** Left-to-right enough, compared with up or down, to be a swipe and not a scroll. */
const HORIZONTAL_RATIO = 1.5

/** A touch held this long before moving is a long press (e.g. selecting text), not a swipe. */
const LONG_PRESS_MS = 400

/** A quick flick opens the drawer even if it was short (px per ms). */
const FLICK_SPEED = 0.3

/**
 * What a swipe never starts on: fields and media controls take their own
 * drags, and a dialog (an open image or video, a panel) sits above the chat.
 */
const IGNORED =
  'input, textarea, select, [contenteditable], video, [role="dialog"], [data-no-swipe]'

/** Whether something between the touch and `root` scrolls sideways (it gets the swipe). */
function scrollsSideways(from: Element, root: Element) {
  for (let el: Element | null = from; el && el !== root; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth) continue
    const { overflowX } = getComputedStyle(el)
    if (overflowX === 'auto' || overflowX === 'scroll') return true
  }
  return false
}

/**
 * A left-to-right swipe across `target` that opens a drawer, as in iOS apps.
 *
 * While the finger is down, `offset` is how far it has dragged the drawer in
 * (0 to `width()`), so the drawer can follow it; otherwise it's null. On
 * release the drawer opens if it was dragged a third of the way, or flicked.
 * A swipe that starts more up or down than sideways is left to scrolling,
 * and one on a field, a dialog or anything that scrolls sideways is left to it.
 */
export function useSwipeToOpen(options: {
  target: Ref<HTMLElement | null>
  /** Checked when a touch starts: whether a swipe may open the drawer now. */
  enabled: () => boolean
  /** The drawer's width in px. */
  width: () => number
  open: () => void
}) {
  const offset = ref<number | null>(null)

  let startX = 0
  let startY = 0
  let startT = 0
  let lastX = 0
  let lastT = 0
  let speed = 0
  /** pending: not yet sure it's a swipe; dragging: it is. */
  let state: 'idle' | 'pending' | 'dragging' = 'idle'

  function reset() {
    state = 'idle'
    offset.value = null
  }

  function onStart(event: TouchEvent) {
    reset()
    const root = options.target.value
    const target = event.target as Element | null
    if (!root || !target || event.touches.length !== 1 || !options.enabled()) return
    if (target.closest(IGNORED) || scrollsSideways(target, root)) return
    const touch = event.touches[0]
    startX = lastX = touch.clientX
    startY = touch.clientY
    startT = lastT = event.timeStamp
    speed = 0
    state = 'pending'
  }

  function onMove(event: TouchEvent) {
    if (state === 'idle') return
    if (event.touches.length !== 1) return reset()
    const touch = event.touches[0]
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY

    if (state === 'pending') {
      if (Math.hypot(dx, dy) < SLOP_PX) return
      if (event.timeStamp - startT > LONG_PRESS_MS) return reset()
      if (dx <= 0 || Math.abs(dx) < Math.abs(dy) * HORIZONTAL_RATIO) return reset()
      state = 'dragging'
    }

    // Ours now: don't scroll the chat under the drawer.
    if (event.cancelable) event.preventDefault()
    const elapsed = event.timeStamp - lastT
    if (elapsed > 0) speed = (touch.clientX - lastX) / elapsed
    lastX = touch.clientX
    lastT = event.timeStamp
    offset.value = Math.min(Math.max(dx, 0), options.width())
  }

  function onEnd() {
    const dragged = state === 'dragging' ? (offset.value ?? 0) : 0
    reset()
    if (!dragged) return
    // Far enough, unless flicked back; or flicked open however short.
    const far = dragged >= options.width() / 3 && speed > -FLICK_SPEED
    if (far || speed >= FLICK_SPEED) options.open()
  }

  onMounted(() => {
    const root = options.target.value
    if (!root) return
    root.addEventListener('touchstart', onStart, { passive: true })
    // Not passive: once it's a swipe, the page mustn't scroll.
    root.addEventListener('touchmove', onMove, { passive: false })
    root.addEventListener('touchend', onEnd)
    root.addEventListener('touchcancel', reset)
  })

  onBeforeUnmount(() => {
    const root = options.target.value
    if (!root) return
    root.removeEventListener('touchstart', onStart)
    root.removeEventListener('touchmove', onMove)
    root.removeEventListener('touchend', onEnd)
    root.removeEventListener('touchcancel', reset)
  })

  return { offset }
}
