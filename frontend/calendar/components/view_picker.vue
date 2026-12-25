<script setup lang="ts">
/**
 * Picks the calendar's view on narrow screens (wide ones show the segmented
 * control). A menu in the same style as the account menu, not the system's
 * select: the current view is checked, and each shows its shortcut key.
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  Calendar,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronDown,
  Columns3,
  LayoutGrid,
  List,
} from '@lucide/vue'
import { VIEWS, VIEW_LABELS, type View } from '~/calendar/lib/views'
import { menu } from '~/styles'

const props = defineProps<{ view: View }>()
const emit = defineEmits<{ pick: [view: View] }>()

const ICONS = {
  'year': LayoutGrid,
  'month': Calendar,
  'week': CalendarRange,
  '3day': Columns3,
  'day': CalendarDays,
  'agenda': List,
} as const
/** The keys calendar.vue listens for. */
const KEYS = { 'year': 'Y', 'month': 'M', 'week': 'W', '3day': 'X', 'day': 'D', 'agenda': 'A' }

const open = ref(false)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)

const items = () => [
  ...(panel.value?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []),
]

/** Opens with the current view focused, so arrows move from there. */
async function show() {
  open.value = true
  await nextTick()
  const list = items()
  ;(list[VIEWS.indexOf(props.view)] ?? list[0])?.focus()
}

function close(refocus = false) {
  open.value = false
  if (refocus) trigger.value?.focus()
}

function pick(view: View) {
  close(true)
  if (view !== props.view) emit('pick', view)
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    void show()
  }
}

function onPanelKeydown(event: KeyboardEvent) {
  const list = items()
  const index = list.indexOf(document.activeElement as HTMLElement)
  const focus = (i: number) => list[(i + list.length) % list.length]?.focus()
  switch (event.key) {
    case 'ArrowDown':
      event.preventDefault()
      return focus(index + 1)
    case 'ArrowUp':
      event.preventDefault()
      return focus(index - 1)
    case 'Home':
      event.preventDefault()
      return focus(0)
    case 'End':
      event.preventDefault()
      return focus(list.length - 1)
    case 'Escape':
      event.preventDefault()
      return close(true)
    case 'Tab':
      return close()
  }
  // The view's shortcut picks it while the menu is open, too.
  const byKey = VIEWS.find((v) => KEYS[v].toLowerCase() === event.key.toLowerCase())
  if (byKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    event.stopPropagation()
    pick(byKey)
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      :class="[
        'relative inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-ui border bg-card pr-2.5 pl-3 text-px-13.5 font-medium text-ink transition-[background-color,border-color,scale] duration-150 after:absolute after:inset-x-0 after:-inset-y-0.5 hover:bg-paper focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none active:scale-96',
        open ? 'border-line-2 bg-paper' : 'border-line-2',
      ]"
      aria-haspopup="menu"
      :aria-expanded="open"
      aria-controls="view-menu"
      data-testid="view-select"
      @click="open ? close() : show()"
      @keydown="onTriggerKeydown"
    >
      <span class="sr-only">View:</span>
      {{ VIEW_LABELS[view] }}
      <ChevronDown
        :size="15"
        :class="[
          'text-muted transition-transform duration-200 motion-reduce:transition-none',
          open && 'rotate-180',
        ]"
        aria-hidden="true"
      />
    </button>

    <Transition
      enter-active-class="transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none"
      enter-from-class="opacity-0 scale-96"
      leave-active-class="transition-[opacity,scale] duration-100 ease-in motion-reduce:transition-none"
      leave-to-class="opacity-0 scale-96"
    >
      <div
        v-if="open"
        id="view-menu"
        ref="panel"
        role="menu"
        aria-label="View"
        :class="[menu.panel, 'w-48']"
        @keydown="onPanelKeydown"
      >
        <button
          v-for="v in VIEWS"
          :key="v"
          type="button"
          role="menuitemradio"
          tabindex="-1"
          :aria-checked="view === v"
          :class="[
            menu.item,
            view === v && 'bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] text-ink',
          ]"
          :data-testid="`view-option-${v}`"
          @click="pick(v)"
        >
          <component
            :is="ICONS[v]"
            :size="15"
            :class="view === v ? 'text-ink' : 'text-muted'"
            aria-hidden="true"
          />
          <span class="flex-1">{{ VIEW_LABELS[v] }}</span>
          <Check v-if="view === v" :size="15" class="text-btn" aria-hidden="true" />
          <kbd
            v-else
            class="text-px-11.5 font-normal text-subtle [@media(pointer:coarse)]:hidden"
            aria-hidden="true"
          >
            {{ KEYS[v] }}
          </kbd>
        </button>
      </div>
    </Transition>
  </div>
</template>
