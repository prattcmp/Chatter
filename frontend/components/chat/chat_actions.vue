<script setup lang="ts">
/**
 * The buttons at the top of a chat. Side by side where there's room; at
 * phone width, one button that opens them as a menu, so the recipients keep
 * the space. Only one of the two is in the page at a time, so test ids stay
 * unique.
 */
import { type Component, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Ellipsis } from '@lucide/vue'
import { iconButton } from '~/styles'

export type ChatAction = {
  key: string
  label: string
  icon: Component
  /** Highlights the icon, like a timer that's set. */
  active?: boolean
  disabled?: boolean
  testId?: string
}

defineProps<{ actions: ChatAction[] }>()
const emit = defineEmits<{ choose: [key: string] }>()

const NARROW = '(max-width: 720px)'
const query = window.matchMedia(NARROW)
const narrow = ref(query.matches)
const onChange = (event: MediaQueryListEvent) => {
  narrow.value = event.matches
  open.value = false
}

const open = ref(false)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)

const items = () => [
  ...(panel.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []),
]

async function show(focusFirst = false) {
  open.value = true
  if (focusFirst) {
    await nextTick()
    items()[0]?.focus()
  }
}

function close(refocus = false) {
  open.value = false
  if (refocus) trigger.value?.focus()
}

function choose(key: string) {
  close()
  emit('choose', key)
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    show(true)
  }
}

/** Arrow keys move between items; Escape and Tab close the menu. */
function onPanelKeydown(event: KeyboardEvent) {
  const list = items()
  const index = list.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    list[(index + step + list.length) % list.length]?.focus()
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    list[event.key === 'Home' ? 0 : list.length - 1]?.focus()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    close(true)
  } else if (event.key === 'Tab') {
    close()
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}
onMounted(() => {
  query.addEventListener('change', onChange)
  document.addEventListener('pointerdown', onDocumentPointerDown)
})
onBeforeUnmount(() => {
  query.removeEventListener('change', onChange)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
})

const item =
  'flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 text-left text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] hover:text-ink focus-visible:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] focus-visible:text-ink focus-visible:outline-none disabled:cursor-default disabled:opacity-50'
</script>

<template>
  <div v-if="narrow && actions.length" ref="root" class="relative shrink-0">
    <button
      ref="trigger"
      type="button"
      :class="[iconButton, open && 'border-line-2 bg-card text-ink']"
      aria-label="Chat options"
      aria-haspopup="menu"
      :aria-expanded="open"
      aria-controls="chat-actions"
      data-testid="chat-actions"
      @click="open ? close() : show()"
      @keydown="onTriggerKeydown"
    >
      <Ellipsis :size="16" />
    </button>
    <div
      v-show="open"
      id="chat-actions"
      ref="panel"
      role="menu"
      aria-label="Chat options"
      class="absolute top-full right-0 z-50 mt-2 w-60 origin-top-right rounded-ui border border-line bg-card p-1 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)]"
      @keydown="onPanelKeydown"
    >
      <button
        v-for="action in actions"
        :key="action.key"
        type="button"
        role="menuitem"
        tabindex="-1"
        :class="item"
        :disabled="action.disabled"
        :data-testid="action.testId"
        @click="choose(action.key)"
      >
        <component
          :is="action.icon"
          :size="15"
          :class="['shrink-0', action.active ? 'text-ink' : 'text-muted']"
        />
        {{ action.label }}
      </button>
    </div>
  </div>
  <template v-else>
    <button
      v-for="action in actions"
      :key="action.key"
      type="button"
      :class="[iconButton, action.active && 'text-ink!']"
      :title="action.label"
      :aria-label="action.label"
      :disabled="action.disabled"
      :data-testid="action.testId"
      @click="emit('choose', action.key)"
    >
      <component :is="action.icon" :size="16" />
    </button>
  </template>
</template>
