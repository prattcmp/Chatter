import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** How far the finger moves before it's clear which way it's going. */
const SLOP_PX = 8

/** The list follows the finger at half its speed, so a pull feels like one. */
const FOLLOW = 0.5

/** The furthest the list is pulled down, however far the finger goes. */
const MAX_PX = 96

/** Pulled this far, letting go counts. */
const ENOUGH_PX = 56

/** Where the list waits while what was asked for runs. */
const WAIT_PX = 48

/**
 * Pulling a list down from its top and letting go, as in iOS apps. `run` is
 * what that asks for.
 *
 * `offset` is how far down to draw the list. On the iPhone the list can also
 * stretch past its top by itself (its scrollTop goes below 0). That's taken off
 * `offset`, so together they follow the finger once, not twice.
 *
 * A finger that goes sideways first isn't pulling (that's a swipe on a row),
 * and one that starts further down the list scrolls it to its top before the
 * pull starts.
 */
export function usePullDown(options: {
  target: Ref<HTMLElement | null>
  run: () => Promise<unknown>
}) {
  /** How far down the list is held, by the finger or while `run` runs. */
  const held = ref(0)
  /** How far the list is stretched past its top by itself. */
  const stretched = ref(0)
  /** The finger is pulling the list now. */
  const pulling = ref(false)
  const running = ref(false)

  const offset = computed(() => Math.max(0, held.value - stretched.value))
  /** 0 to 1: how much of the pull that counts is done. */
  const progress = computed(() => Math.min(1, held.value / ENOUGH_PX))

  /** Where the finger was when the list got to its top; null when this touch isn't a pull. */
  let from: { x: number; y: number } | null = null

  function letGo() {
    from = null
    pulling.value = false
    held.value = running.value ? WAIT_PX : 0
  }

  function onStart(event: TouchEvent) {
    letGo()
    if (running.value || event.touches.length !== 1) return
    from = { x: event.touches[0].clientX, y: event.touches[0].clientY }
  }

  function onMove(event: TouchEvent) {
    const list = options.target.value
    if (!list || !from) return
    if (event.touches.length !== 1) return letGo()
    const { clientX: x, clientY: y } = event.touches[0]

    if (!pulling.value) {
      // Not at the top yet: the list scrolls, and a pull would start from here.
      if (list.scrollTop > 0) {
        from = { x, y }
        return
      }
      const dx = x - from.x
      const dy = y - from.y
      if (Math.hypot(dx, dy) < SLOP_PX) return
      if (dy <= Math.abs(dx)) return letGo()
      pulling.value = true
    }

    // Ours now: the page doesn't scroll or stretch under the finger. Where the
    // iPhone already started stretching the list, this can't be stopped any more.
    if (event.cancelable) event.preventDefault()
    held.value = Math.min(MAX_PX, Math.max(0, (y - from.y) * FOLLOW))
  }

  async function onEnd() {
    const enough = pulling.value && held.value >= ENOUGH_PX
    if (enough) running.value = true
    letGo()
    if (!enough) return
    try {
      await options.run()
    } finally {
      running.value = false
      held.value = 0
    }
  }

  function onScroll() {
    stretched.value = Math.max(0, -(options.target.value?.scrollTop ?? 0))
  }

  let listening: HTMLElement | null = null
  onMounted(() => {
    listening = options.target.value
    listening?.addEventListener('touchstart', onStart, { passive: true })
    // Not passive: once it's a pull, the page mustn't scroll.
    listening?.addEventListener('touchmove', onMove, { passive: false })
    listening?.addEventListener('touchend', onEnd)
    listening?.addEventListener('touchcancel', letGo)
    listening?.addEventListener('scroll', onScroll, { passive: true })
  })
  onBeforeUnmount(() => {
    listening?.removeEventListener('touchstart', onStart)
    listening?.removeEventListener('touchmove', onMove)
    listening?.removeEventListener('touchend', onEnd)
    listening?.removeEventListener('touchcancel', letGo)
    listening?.removeEventListener('scroll', onScroll)
  })

  return { offset, progress, pulling, running }
}
