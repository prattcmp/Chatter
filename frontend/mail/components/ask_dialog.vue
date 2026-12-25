<script setup lang="ts">
/** The dialog lib/ask.ts opens: a title, one field, Cancel and OK. */
import { nextTick, ref, watch } from 'vue'
import { question } from '~/mail/lib/ask'
import { button, field } from '~/styles'

const input = ref<HTMLInputElement | null>(null)
const value = ref('')

watch(
  () => question.current,
  async (current) => {
    if (!current) return
    value.value = current.value
    await nextTick()
    input.value?.focus()
    input.value?.select()
  }
)
</script>

<template>
  <div
    v-if="question.current"
    class="fixed inset-0 z-[60] grid place-items-center bg-black/30 p-4"
    @mousedown.self="question.current.resolve(null)"
  >
    <form
      role="dialog"
      aria-modal="true"
      :aria-label="question.current.title"
      class="w-full max-w-[380px] rounded-card border border-line-2 bg-card p-5 shadow-[0_10px_40px_-12px_rgba(0,0,0,0.35)]"
      data-testid="ask-dialog"
      @submit.prevent="question.current.resolve(value)"
      @keydown.esc.prevent="question.current.resolve(null)"
    >
      <h2 class="font-semibold">{{ question.current.title }}</h2>
      <label class="mt-3 flex flex-col gap-1.5">
        <span class="sr-only">{{ question.current.label }}</span>
        <input ref="input" v-model="value" :class="field.input" data-testid="ask-input" />
      </label>
      <div class="mt-4 flex justify-end gap-2">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="question.current.resolve(null)"
        >
          Cancel
        </button>
        <button type="submit" :class="button({ size: 'sm' })" data-testid="ask-ok">
          {{ question.current.action }}
        </button>
      </div>
    </form>
  </div>
</template>
