<script setup lang="ts">
/** Message box: Enter sends, Shift+Enter adds a line. */
import { nextTick, ref } from 'vue'
import { SendHorizontal } from '@lucide/vue'
import { iconButton } from '~/styles'

const props = defineProps<{
  disabled?: boolean
  placeholder?: string
  sending?: boolean
  /** Why the last send failed, shown in red under the box. */
  notice?: string | null
}>()
const emit = defineEmits<{ send: [text: string] }>()

const text = ref('')
const textarea = ref<HTMLTextAreaElement | null>(null)

function resize() {
  const el = textarea.value
  if (!el) return
  el.style.height = 'auto'
  // border-box: the height includes the border, scrollHeight doesn't.
  const border = el.offsetHeight - el.clientHeight
  el.style.height = `${Math.min(el.scrollHeight + border, 200)}px`
}

async function send() {
  const value = text.value.trim()
  if (!value || props.disabled || props.sending) return
  emit('send', value)
  text.value = ''
  await nextTick()
  resize()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    send()
  }
}

/** Puts back a message that couldn't be sent, unless something else was typed. */
async function restore(value: string) {
  if (text.value) return
  text.value = value
  await nextTick()
  resize()
}

defineExpose({ focus: () => textarea.value?.focus(), restore })
</script>

<template>
  <!-- Its background runs under the home indicator; the field stays above it. -->
  <form
    class="border-t border-line bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
    @submit.prevent="send"
  >
    <div class="mx-auto flex max-w-[760px] items-end gap-2">
      <textarea
        ref="textarea"
        v-model="text"
        name="message"
        rows="1"
        maxlength="10000"
        :disabled="disabled"
        :placeholder="placeholder ?? 'Write a message'"
        aria-label="Message"
        class="max-h-[200px] min-h-10 flex-1 resize-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden rounded-ui border border-line-2 bg-field px-3 py-2 text-[14.5px] pointer-coarse:text-base text-ink transition-[border-color,box-shadow] duration-150 placeholder:text-subtle focus:border-brand focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none disabled:opacity-60"
        @input="resize"
        @keydown="onKeydown"
      />
      <button
        type="submit"
        :class="[
          iconButton,
          'size-10 border-transparent bg-btn text-btn-fg hover:bg-btn hover:text-btn-fg disabled:opacity-70 dark:text-white dark:hover:text-white',
        ]"
        :disabled="disabled || sending || !text.trim()"
        aria-label="Send"
      >
        <SendHorizontal :size="17" />
      </button>
    </div>
    <p
      v-if="notice"
      class="mx-auto mt-1 max-w-[760px] px-1 text-[12px] text-danger"
      role="alert"
      data-testid="send-notice"
    >
      {{ notice }}
    </p>
  </form>
</template>
