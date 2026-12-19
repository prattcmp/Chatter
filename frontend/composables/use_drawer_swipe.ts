import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** How far the finger moves before the swipe counts as one direction or the other. */
const SLOP_PX = 10

/** Sideways enough, compared with up or down, to be a swipe and not a scroll. */
const HORIZONTAL_RATIO = 1.5

/** A touch held this long before moving is a long press (e.g. selecting text), not a swipe. */
const LONG_PRESS_MS = 400

/** A quick flick opens or closes the drawer even if it was short (px per ms). */
const FLICK_SPEED = 0.3

/**
 * What a swipe never starts on: fields and media controls take their own
 * drags, and a dialog (an open image or video, a panel) sits above the page.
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
 * Swipes across `target` that open a drawer on the left (left to right) and
 * close it again (right to left), as in iOS apps.
 *
 * While the finger is down, `offset` is how far open the drawer is (0 to
 * `width()`), so it can follow the finger; otherwise it's null. On release the
 * drawer opens or closes if it was dragged a third of the way, or flicked; if
 * not, it goes back. A swipe that starts more up or down than sideways is left
 * to scrolling, and one on a field, a dialog or anything that scrolls sideways
 * is left to it.
 */
export function useDrawerSwipe(options: {
  target: Ref<HTMLElement | null>
  /**
   * Checked when a touch starts: which swipe may happen now (open while the
   * drawer is closed, close while it's open), or null for neither.
   */
  mode: () => 'open' | 'close' | null
  /** The drawer's width in px. */
  width: () => number
  open: () => void
  close: () => void
}) {
  const offset = ref<number | null>(null)

  /** This touch's swipe: open (left to right) or close (right to left). */
  let mode: 'open' | 'close' = 'open'
  /** +1 when the swipe goes right, -1 when it goes left. */
  let direction = 1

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
    const allowed = options.mode()
    if (!root || !target || event.touches.length !== 1 || !allowed) return
    if (target.closest(IGNORED) || scrollsSideways(target, root)) return
    mode = allowed
    direction = mode === 'open' ? 1 : -1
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
      if (dx * direction <= 0 || Math.abs(dx) < Math.abs(dy) * HORIZONTAL_RATIO) return reset()
      state = 'dragging'
    }

    // Ours now: don't scroll what's under the finger.
    if (event.cancelable) event.preventDefault()
    const elapsed = event.timeStamp - lastT
    if (elapsed > 0) speed = (touch.clientX - lastX) / elapsed
    lastX = touch.clientX
    lastT = event.timeStamp
    const width = options.width()
    const open = mode === 'open' ? dx : width + dx
    offset.value = Math.min(Math.max(open, 0), width)
  }

  function onEnd() {
    const open = state === 'dragging' ? offset.value : null
    const width = options.width()
    // How far the drawer moved the way this swipe goes, and how fast.
    let moved = 0
    if (open !== null) moved = mode === 'open' ? open : width - open
    const along = speed * direction
    reset()
    if (!moved) return
    // Far enough, unless flicked back; or flicked however short.
    const far = moved >= width / 3 && along > -FLICK_SPEED
    if (!far && along < FLICK_SPEED) return
    if (mode === 'open') options.open()
    else options.close()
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
