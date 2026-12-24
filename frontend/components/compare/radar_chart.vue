<script setup lang="ts">
/**
 * The /compare page's radar: one axis per category, each app's share of the
 * points there (0 at the center, all of them at the edge). Clicking a
 * category's name picks that category.
 */
import { computed } from 'vue'
import {
  APP_COLORS,
  APP_DASHES,
  APP_NAMES,
  CATEGORIES,
  type AppId,
  type CategoryId,
} from '@shared/comparison'

const props = defineProps<{
  /** Per app, a 0..1 share for each category, in CATEGORIES order. */
  shares: Record<AppId, number[]>
  apps: AppId[]
  selected: CategoryId | 'all'
}>()
const emit = defineEmits<{ select: [category: CategoryId] }>()

const CX = 220
const CY = 175
const R = 118
const LABEL_R = R + 22
const RINGS = [0.25, 0.5, 0.75, 1]

const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / CATEGORIES.length
const point = (i: number, r: number) => ({
  x: CX + r * Math.cos(angle(i)),
  y: CY + r * Math.sin(angle(i)),
})
const polygon = (values: number[]) =>
  values
    .map((value, i) => {
      const { x, y } = point(i, Math.max(value, 0.02) * R)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')

const rings = RINGS.map((ring) => polygon(CATEGORIES.map(() => ring)))

const labels = CATEGORIES.map((category, i) => {
  const { x, y } = point(i, LABEL_R)
  const anchor = Math.abs(x - CX) < 4 ? 'middle' : x > CX ? 'start' : 'end'
  return { ...category, x, y: y + (y > CY + 4 ? 12 : y < CY - 4 ? -2 : 4), anchor }
})

/** In words, for screen readers. */
const summary = computed(() =>
  props.apps
    .map(
      (app) =>
        `${APP_NAMES[app]}: ` +
        CATEGORIES.map((c, i) => `${c.name} ${Math.round(props.shares[app][i] * 100)}%`).join(', ')
    )
    .join('. ')
)

function onKey(event: KeyboardEvent, category: CategoryId) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    emit('select', category)
  }
}
</script>

<template>
  <svg viewBox="0 0 440 350" class="h-auto w-full" role="img" :aria-label="summary">
    <g class="text-line-2">
      <polygon
        v-for="(ring, i) in rings"
        :key="i"
        :points="ring"
        fill="none"
        stroke="currentColor"
        stroke-width="1"
      />
      <line
        v-for="(category, i) in CATEGORIES"
        :key="category.id"
        :x1="CX"
        :y1="CY"
        :x2="point(i, R).x"
        :y2="point(i, R).y"
        stroke="currentColor"
        stroke-width="1"
      />
    </g>

    <g
      v-for="app in apps"
      :key="app"
      :style="{ color: APP_COLORS[app] }"
      class="transition-opacity duration-200"
    >
      <polygon
        :points="polygon(shares[app])"
        fill="currentColor"
        fill-opacity="0.12"
        stroke="currentColor"
        stroke-width="2"
        stroke-linejoin="round"
        :stroke-dasharray="APP_DASHES[app]"
      />
      <circle
        v-for="(value, i) in shares[app]"
        :key="i"
        :cx="point(i, Math.max(value, 0.02) * R).x"
        :cy="point(i, Math.max(value, 0.02) * R).y"
        r="3"
        fill="currentColor"
      />
    </g>

    <g
      v-for="label in labels"
      :key="label.id"
      role="button"
      tabindex="0"
      :aria-pressed="selected === label.id"
      :aria-label="`Show ${label.name}`"
      class="cursor-pointer outline-none focus-visible:[&>text]:underline"
      @click="emit('select', label.id)"
      @keydown="onKey($event, label.id)"
    >
      <text
        :x="label.x"
        :y="label.y"
        :text-anchor="label.anchor"
        :class="[
          'text-px-12.5 font-medium transition-colors',
          selected === label.id ? 'fill-ink' : 'fill-muted hover:fill-ink',
        ]"
      >
        {{ label.short }}
      </text>
    </g>
  </svg>
</template>
