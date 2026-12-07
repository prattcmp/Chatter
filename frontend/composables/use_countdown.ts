import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/**
 * Counts down from `seconds` to 0, once a second. Restarts whenever the
 * source changes (e.g. the page reloads with a fresh cooldown after a resend).
 */
export function useCountdown(seconds: () => number): Ref<number> {
  const remaining = ref(0)
  let timer: ReturnType<typeof setInterval> | undefined

  const stop = () => {
    if (timer) clearInterval(timer)
    timer = undefined
  }

  const start = (from: number) => {
    stop()
    // Count against the clock, so a throttled background tab stays accurate.
    const endsAt = Date.now() + Math.max(0, from) * 1000
    const tick = () => {
      remaining.value = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
      if (remaining.value === 0) stop()
    }
    tick()
    if (remaining.value > 0) timer = setInterval(tick, 1000)
  }

  watch(seconds, start, { immediate: true })
  onBeforeUnmount(stop)

  return remaining
}
