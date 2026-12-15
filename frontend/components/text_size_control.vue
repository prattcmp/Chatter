<script setup lang="ts">
/**
 * Text size, next to the theme toggle: a button that opens a small panel
 * with A− and A+ (80% to 150%, in steps of 10%) and a way back to 100%.
 * It changes font sizes only, on this device (see ~/lib/text_size).
 */
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { ALargeSmall, Minus, Plus } from '@lucide/vue'
import { TEXT_SIZE, stepTextSize } from '@shared/text_size'
import { setTextSize, textSize } from '~/lib/text_size'
import { iconButton, link } from '~/styles'

const open = ref(false)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panelId = useId()
const labelId = useId()

function close(refocus = false) {
  open.value = false
  if (refocus) trigger.value?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    close(true)
  }
}

/** Clicking or tabbing anywhere else closes it. */
function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}
function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget as Node | null
  if (open.value && next && !root.value?.contains(next)) close()
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))

const step = (direction: 1 | -1) => setTextSize(stepTextSize(textSize.value, direction))

const control =
  'inline-grid size-9 cursor-pointer place-items-center rounded-ui border border-line-2 text-ink-2 transition-[background-color,color,scale] duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] hover:text-ink active:scale-96 disabled:cursor-default disabled:opacity-40 disabled:active:scale-100'
</script>

<template>
  <div ref="root" class="relative" @keydown="onKeydown" @focusout="onFocusOut">
    <button
      ref="trigger"
      type="button"
      :class="[iconButton, open && 'border-line-2 bg-card text-ink']"
      :aria-label="`Text size: ${textSize}%`"
      :aria-expanded="open"
      :aria-controls="panelId"
      data-testid="text-size"
      @click="open = !open"
    >
      <ALargeSmall :size="17" />
    </button>

    <div
      v-show="open"
      :id="panelId"
      role="group"
      :aria-labelledby="labelId"
      class="absolute top-full right-0 z-50 mt-2 w-56 rounded-ui border border-line bg-card p-3 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)]"
    >
      <p :id="labelId" class="text-px-13 font-medium text-ink">Text size</p>
      <div class="mt-2.5 flex items-center justify-between gap-2">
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
      <div class="mt-2.5 flex items-baseline justify-between gap-2">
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
  </div>
</template>
