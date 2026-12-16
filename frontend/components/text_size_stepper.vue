<script setup lang="ts">
/**
 * A−, the current text size and A+, with Reset under them. Used by the
 * header's text size panel and Settings → Appearance; both change the same
 * setting (~/lib/text_size), so they always show the same size.
 */
import { Minus, Plus } from '@lucide/vue'
import { TEXT_SIZE, stepTextSize } from '@shared/text_size'
import { setTextSize, textSize } from '~/lib/text_size'
import { link } from '~/styles'

const step = (direction: 1 | -1) => setTextSize(stepTextSize(textSize.value, direction))

const control =
  'inline-grid size-9 cursor-pointer place-items-center rounded-ui border border-line-2 text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] hover:text-ink active:scale-96 disabled:cursor-default disabled:opacity-40 disabled:active:scale-100'
</script>

<template>
  <div class="flex flex-col gap-2.5">
    <div class="flex items-center justify-between gap-2">
      <button
        type="button"
        :class="control"
        aria-label="Smaller text"
        data-testid="text-size-smaller"
        :disabled="textSize <= TEXT_SIZE.min"
        @click="step(-1)"
      >
        <Minus :size="15" />
      </button>
      <output
        class="text-sm font-medium text-ink tabular-nums"
        aria-live="polite"
        data-testid="text-size-value"
      >
        {{ textSize }}%
      </output>
      <button
        type="button"
        :class="control"
        aria-label="Larger text"
        data-testid="text-size-larger"
        :disabled="textSize >= TEXT_SIZE.max"
        @click="step(1)"
      >
        <Plus :size="15" />
      </button>
    </div>
    <div class="flex items-baseline justify-between gap-2">
      <span class="text-px-12 text-muted">On this device only</span>
      <button
        type="button"
        :class="[
          link,
          'text-px-12.5 disabled:cursor-default disabled:no-underline disabled:opacity-40',
        ]"
        data-testid="text-size-reset"
        :disabled="textSize === TEXT_SIZE.normal"
        @click="setTextSize(TEXT_SIZE.normal)"
      >
        Reset
      </button>
    </div>
  </div>
</template>
