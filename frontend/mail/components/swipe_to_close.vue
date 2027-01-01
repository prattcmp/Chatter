<script setup lang="ts">
/**
 * A page that closes with a swipe from left to right, as in iOS apps: it
 * follows the finger, uncovers what's below it, and on release goes on its way
 * or back, by how far and how fast it was going.
 *
 * It's really scrolling sideways, between the page and an empty one to its
 * left. Listening for touches wouldn't do: on the iPhone, none that start on
 * an HTML email ever reach the app (its frame runs no scripts, and WebKit then
 * drops the listeners of the page around it too, https://webkit.org/b/218086).
 * Scrolling needs no listeners there. It also leaves up and down, links,
 * selecting text and what scrolls sideways itself to work as they do.
 *
 * Nothing on the page may change because a swipe began. When what's below was
 * shown only then, the page jumped back within a frame on the iPhone, or stayed
 * partly aside. So what's below is always there, and `settle` is the safety net.
 */
import { onBeforeUnmount, ref } from 'vue'

defineProps<{
  /** Only where a page covers the one below it, so on narrow screens. */
  enabled: boolean
}>()

const emit = defineEmits<{ close: [] }>()

/**
 * How long the page may lie still partly aside before it's sent on its way.
 * Long, since a finger can also hold it there to look at what's below.
 */
const STILL_MS = 2000

const scroller = ref<HTMLElement | null>(null)
let closed = false
let still: ReturnType<typeof setTimeout> | undefined

/** How much of what's below can be seen (px). Right to left, so it counts down from 0. */
const uncovered = (el: HTMLElement) => Math.abs(el.scrollLeft)

function onScroll() {
  const el = scroller.value
  if (!el || closed) return
  clearTimeout(still)
  if (!uncovered(el)) return
  // The last few pixels go slowly, with the list still out of reach below.
  if (uncovered(el) < el.clientWidth - 8) {
    still = setTimeout(settle, STILL_MS)
    return
  }
  closed = true
  emit('close')
}

/** Never left partly aside: on to the nearest side, if the browser didn't see to it. */
function settle() {
  clearTimeout(still)
  const el = scroller.value
  if (!el || closed || !uncovered(el)) return
  const on = uncovered(el) > el.clientWidth / 2
  el.scrollTo({ left: on ? -el.clientWidth : 0, behavior: 'smooth' })
}

onBeforeUnmount(() => clearTimeout(still))
</script>

<template>
  <!-- Right to left: the first page is where scrolling starts, and the next is on its left. -->
  <div
    ref="scroller"
    dir="rtl"
    :class="[
      'flex min-h-0 flex-1',
      enabled &&
        'max-[720px]:snap-x max-[720px]:snap-mandatory max-[720px]:overflow-x-auto max-[720px]:overflow-y-hidden max-[720px]:overscroll-x-none max-[720px]:[scrollbar-width:none]',
    ]"
    data-testid="swipe-to-close"
    @scroll.passive="onScroll"
    @scrollend.passive="settle"
  >
    <div
      dir="ltr"
      class="flex w-full min-w-0 shrink-0 snap-start flex-col bg-paper max-[720px]:shadow-[0_0_24px_rgb(0_0_0/0.18)]"
    >
      <slot />
    </div>
    <div v-if="enabled" class="w-full shrink-0 snap-start min-[721px]:hidden" aria-hidden="true" />
  </div>
</template>
