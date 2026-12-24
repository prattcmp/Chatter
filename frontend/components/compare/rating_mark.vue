<script setup lang="ts">
/**
 * A rating on the /compare page: a shape and a color, so it reads without
 * color too (filled check, half-filled, crossed ring, dash).
 */
import { RATING_LABELS, type Rating } from '@shared/comparison'

defineProps<{ rating: Rating; label?: boolean }>()

const COLORS: Record<Rating, string> = {
  strong: 'text-ok',
  partial: 'text-warn',
  weak: 'text-danger',
  none: 'text-subtle',
}
</script>

<template>
  <span :class="['inline-flex shrink-0 items-center gap-1.5', COLORS[rating]]">
    <svg viewBox="0 0 16 16" class="size-4" aria-hidden="true">
      <template v-if="rating === 'strong'">
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path
          d="M4.8 8.3l2.1 2.1 4.3-4.6"
          fill="none"
          class="stroke-card"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </template>
      <template v-else-if="rating === 'partial'">
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M8 1.75a6.25 6.25 0 0 1 0 12.5z" fill="currentColor" />
      </template>
      <template v-else-if="rating === 'weak'">
        <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path
          d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
        />
      </template>
      <path v-else d="M4 8h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
    </svg>
    <span v-if="label" class="text-px-12.5 font-medium">{{ RATING_LABELS[rating] }}</span>
    <span v-else class="sr-only">{{ RATING_LABELS[rating] }}</span>
  </span>
</template>
