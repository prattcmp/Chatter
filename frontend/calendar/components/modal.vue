<script setup lang="ts">
/**
 * A dialog over the page: a centered card on wide screens, a sheet from the
 * bottom on phones. Escape or a click outside closes it (unless `persistent`).
 * Focus moves into it when it opens and back where it was when it closes.
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { X } from '@lucide/vue'
import { iconButton } from '~/styles'

const props = withDefaults(
  defineProps<{ title: string; width?: string; persistent?: boolean; hideTitle?: boolean }>(),
  { width: '480px', persistent: false, hideTitle: false }
)
const emit = defineEmits<{ close: [] }>()

const panel = ref<HTMLElement | null>(null)
const opener = document.activeElement as HTMLElement | null

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented) {
    event.preventDefault()
    emit('close')
  }
  // Keep Tab inside the dialog.
  if (event.key === 'Tab' && panel.value) {
    const focusable = [
      ...panel.value.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      ),
    ].filter((el) => !el.hasAttribute('disabled') && el.offsetParent !== null)
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
}

onMounted(async () => {
  await nextTick()
  const autofocus = panel.value?.querySelector<HTMLElement>('[autofocus], [data-autofocus]')
  ;(autofocus ?? panel.value)?.focus()
})
onBeforeUnmount(() => opener?.focus?.())

function onBackdrop() {
  if (!props.persistent) emit('close')
}
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed inset-0 z-50 flex items-center justify-center p-4 max-[640px]:items-end max-[640px]:p-0"
      @keydown="onKeydown"
    >
      <div
        class="absolute inset-0 bg-[rgba(10,8,21,0.38)] motion-safe:animate-[fade_0.15s_ease-out]"
        aria-hidden="true"
        @click="onBackdrop"
      />
      <div
        ref="panel"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
        class="relative flex max-h-[calc(100dvh-32px)] w-full flex-col overflow-hidden rounded-card border border-line-2 bg-card shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_36px_70px_-30px_rgba(10,10,11,0.5)] outline-none motion-safe:animate-rise dark:shadow-[0_36px_80px_-40px_rgba(0,0,0,0.85)] max-[640px]:max-h-[calc(100dvh-env(safe-area-inset-top)-12px)] max-[640px]:rounded-b-none max-[640px]:pb-[env(safe-area-inset-bottom)]"
        :style="{ maxWidth: width }"
      >
        <header
          class="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3.5"
          :class="hideTitle && 'sr-only'"
        >
          <h2 class="truncate text-px-15 font-semibold tracking-[-0.01em]">{{ title }}</h2>
          <div class="flex items-center gap-1.5">
            <slot name="header-actions" />
            <button type="button" :class="iconButton" aria-label="Close" @click="emit('close')">
              <X :size="16" />
            </button>
          </div>
        </header>
        <div class="min-h-0 flex-1 overflow-y-auto scroll-quiet">
          <slot />
        </div>
        <footer
          v-if="$slots.footer"
          class="flex shrink-0 items-center justify-end gap-2.5 border-t border-line px-5 py-3.5"
        >
          <slot name="footer" />
        </footer>
      </div>
    </div>
  </Teleport>
</template>
