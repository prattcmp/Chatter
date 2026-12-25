<script setup lang="ts">
/**
 * A button that opens a small menu below it (snooze times, send later,
 * templates, "More"). The menu is drawn over the page, so toolbars that
 * scroll sideways don't cut it off. Escape or a click elsewhere closes it.
 */
import { nextTick, onBeforeUnmount, ref } from 'vue'

const props = withDefaults(
  defineProps<{
    label: string
    buttonClass: string
    testid?: string
    align?: 'start' | 'end'
    disabled?: boolean
  }>(),
  { align: 'start', testid: undefined, disabled: false }
)

const open = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLDivElement | null>(null)
const position = ref({ top: 0, left: 0 as number | null, right: null as number | null })

function place() {
  const box = trigger.value?.getBoundingClientRect()
  if (!box) return
  const top = box.bottom + 4
  if (props.align === 'end') {
    position.value = { top, left: null, right: Math.max(8, window.innerWidth - box.right) }
  } else {
    position.value = {
      top,
      left: Math.max(8, Math.min(box.left, window.innerWidth - 264)),
      right: null,
    }
  }
}

async function toggle() {
  if (open.value) return close()
  place()
  open.value = true
  await nextTick()
  // Keep it on screen vertically.
  const height = menu.value?.offsetHeight ?? 0
  if (position.value.top + height > window.innerHeight - 8) {
    position.value.top = Math.max(8, window.innerHeight - height - 8)
  }
  menu.value?.querySelector<HTMLElement>('button, input, a')?.focus()
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', close)
}

function close() {
  open.value = false
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('resize', close)
}

function outside(event: Event) {
  const target = event.target as Node
  if (menu.value?.contains(target) || trigger.value?.contains(target)) return
  close()
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.stopPropagation()
    event.preventDefault()
    close()
    trigger.value?.focus()
  }
}

onBeforeUnmount(close)
defineExpose({ toggle, close })
</script>

<template>
  <button
    ref="trigger"
    type="button"
    :class="buttonClass"
    :title="label"
    :aria-label="label"
    aria-haspopup="menu"
    :aria-expanded="open"
    :disabled="disabled"
    :data-testid="testid"
    @click="toggle"
  >
    <slot name="trigger" />
  </button>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menu"
      role="menu"
      :aria-label="label"
      class="fixed z-50 flex max-h-[70vh] w-64 flex-col overflow-y-auto rounded-card border border-line-2 bg-card py-1 text-px-13.5 shadow-[0_8px_30px_rgb(0_0_0/0.16)]"
      :style="{
        top: `${position.top}px`,
        left: position.left === null ? 'auto' : `${position.left}px`,
        right: position.right === null ? 'auto' : `${position.right}px`,
      }"
      :data-testid="testid ? `${testid}-menu` : undefined"
    >
      <slot :close="close" />
    </div>
  </Teleport>
</template>
