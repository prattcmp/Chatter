<script setup lang="ts">
/**
 * Text size, next to the theme toggle: a button that opens a small panel
 * with A− and A+ (80% to 150%, in steps of 10%) and a way back to 100%.
 * It changes font sizes only, on this device (see ~/lib/text_size).
 * Settings → Appearance has the same control.
 */
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { ALargeSmall } from '@lucide/vue'
import TextSizeStepper from '~/components/text_size_stepper.vue'
import { textSize } from '~/lib/text_size'
import { iconButton } from '~/styles'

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
      data-testid="text-size-panel"
      class="absolute top-full right-0 z-50 mt-2 w-56 rounded-ui border border-line bg-card p-3 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)]"
    >
      <p :id="labelId" class="text-px-13 font-medium text-ink">Text size</p>
      <TextSizeStepper class="mt-2.5" />
    </div>
  </div>
</template>
