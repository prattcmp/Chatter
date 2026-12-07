<script setup lang="ts">
// Chatter wordmark, inlined (not <img>) so the colors can follow the theme.
// Colors come from the --logo-* tokens in frontend/css/app.css (light and dark).
//
// On load it shows the full wordmark. COLLAPSE_AFTER_MS later the letters are
// removed one at a time from the right, like backspacing, and the logo narrows
// behind each one until only the mark is left. Hovering (or keyboard focus)
// types the letters back in; leaving removes them again. Layouts are
// persistent, so the initial collapse runs once per full page load.
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { Link } from '@adonisjs/inertia/vue'

/** `route`: where it links (the app uses its chats; elsewhere the home page). */
const props = withDefaults(defineProps<{ height?: number; route?: 'home' | 'chats' }>(), {
  height: 26,
  route: 'home',
})

// Unique per instance, so two logos on one page don't share a gradient id.
const gradientId = `chatter-mark-${useId()}`

const LETTERS = [...'chatter']
const COLLAPSE_AFTER_MS = 500
const LETTER_MS = 65 // time between letters appearing or disappearing
const TEXT_X = 200 // where the text starts, in viewBox units (= the mark's square)
// Negative letter-spacing makes each measured width end slightly inside the last
// glyph; this extra room keeps the last visible letter from being clipped.
const GLYPH_PAD = 10

const visibleLetters = ref(LETTERS.length)
const textEl = ref<SVGTextElement>()

// Text widths in viewBox units for 0..7 letters, measured once the font is in.
// Until then, show the whole 700-wide viewBox.
const textWidths = ref<number[]>()

const width = computed(() => {
  const units = textWidths.value
    ? TEXT_X + textWidths.value[visibleLetters.value] + (visibleLetters.value ? GLYPH_PAD : 0)
    : 700
  return (props.height * units) / 200
})

// The letters step one at a time toward the target count: all of them while
// hovered or before the initial collapse, none otherwise. Changing direction
// midway just reverses from wherever it is.
const hovered = ref(false)
const collapseStarted = ref(false)
const target = computed(() => (hovered.value || !collapseStarted.value ? LETTERS.length : 0))

let stepTimer: ReturnType<typeof setTimeout> | undefined
let collapseTimer: ReturnType<typeof setTimeout> | undefined
const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

function step() {
  stepTimer = undefined
  if (!textWidths.value || visibleLetters.value === target.value) return
  if (reduceMotion()) {
    visibleLetters.value = target.value
    return
  }
  visibleLetters.value += visibleLetters.value < target.value ? 1 : -1
  if (visibleLetters.value !== target.value) stepTimer = setTimeout(step, LETTER_MS)
}

// Start stepping if not already; a running step picks up the new target itself.
watch(target, () => {
  if (!stepTimer) step()
})

/**
 * Resolves once the page is really on screen with Lato in, so the wordmark is
 * measured in the right font and seen for the full COLLAPSE_AFTER_MS.
 * `document.fonts.ready` isn't enough: it resolves at once if Lato hasn't
 * started downloading yet (in dev the CSS arrives via JS). Frames don't run
 * until the page is drawn, which in the iOS app can be seconds after mount.
 */
async function shown() {
  await document.fonts.load('600 112px Lato').catch(() => {})
  if (document.readyState !== 'complete') {
    await new Promise((resolve) => window.addEventListener('load', resolve, { once: true }))
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
}

let unmounted = false

onMounted(async () => {
  await shown()
  const text = textEl.value
  if (!text || unmounted) return
  textWidths.value = LETTERS.map((_, n) => (n ? text.getSubStringLength(0, n) : 0)).concat(
    text.getComputedTextLength()
  )
  collapseTimer = setTimeout(() => (collapseStarted.value = true), COLLAPSE_AFTER_MS)
})
onBeforeUnmount(() => {
  unmounted = true
  clearTimeout(collapseTimer)
  clearTimeout(stepTimer)
})
</script>

<template>
  <Link
    :route="props.route"
    aria-label="Chatter"
    class="inline-flex overflow-hidden transition-[width] duration-[60ms] ease-out motion-reduce:transition-none"
    :style="{ width: `${width}px` }"
    @mouseenter="hovered = true"
    @mouseleave="hovered = false"
    @focus="hovered = true"
    @blur="hovered = false"
  >
    <!-- Full width always; the Link clips it to the visible letters. -->
    <svg
      class="shrink-0"
      :height="height"
      :width="(height * 700) / 200"
      viewBox="0 0 700 200"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          :id="gradientId"
          gradientUnits="userSpaceOnUse"
          x1="20"
          y1="26"
          x2="170"
          y2="174"
        >
          <stop offset="0" class="[stop-color:var(--logo-from)]" />
          <stop offset="1" class="[stop-color:var(--logo-to)]" />
        </linearGradient>
      </defs>
      <g :fill="`url(#${gradientId})`">
        <rect x="55" y="26" width="90" height="16" rx="8" />
        <rect x="33" y="48" width="129" height="16" rx="8" />
        <rect x="23" y="70" width="77" height="16" rx="8" />
        <rect x="20" y="92" width="38" height="16" rx="8" />
        <circle cx="76" cy="100" r="8" />
        <circle cx="98" cy="100" r="8" />
        <rect x="23" y="114" width="89" height="16" rx="8" />
        <rect x="33" y="136" width="117" height="16" rx="8" />
        <rect x="55" y="158" width="73" height="16" rx="8" />
      </g>
      <text
        ref="textEl"
        x="200"
        y="139"
        font-family="Lato, Inter, sans-serif"
        font-weight="600"
        font-size="112"
        letter-spacing="-3.9"
        class="fill-(--logo-text)"
      >
        <!-- Hidden letters keep their space, so measuring and kerning stay put. -->
        <tspan v-for="(letter, i) in LETTERS" :key="i" :fill-opacity="i < visibleLetters ? 1 : 0">
          {{ letter }}
        </tspan>
      </text>
    </svg>
  </Link>
</template>
