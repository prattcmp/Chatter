<script setup lang="ts">
import { ref, watch } from 'vue'
import Modal from '~/calendar/components/modal.vue'
import { question } from '~/calendar/lib/dialogs'
import { button } from '~/styles'
import type { Scope } from '~/calendar/lib/types'

const scope = ref<Scope>('this')
watch(question, (q) => {
  if (q?.kind === 'scope') scope.value = q.allowThis ? 'this' : 'following'
})

const options = (allowThis: boolean) =>
  [
    allowThis && { value: 'this' as const, label: 'This event' },
    { value: 'following' as const, label: 'This and following events' },
    { value: 'all' as const, label: 'All events' },
  ].filter(Boolean) as { value: Scope; label: string }[]

function cancel() {
  const q = question.value
  if (!q) return
  if (q.kind === 'scope') q.resolve(null)
  else q.resolve(false)
}
</script>

<template>
  <Modal
    v-if="question?.kind === 'scope'"
    :title="question.action === 'save' ? 'Save repeating event' : 'Delete repeating event'"
    width="400px"
    @close="cancel"
  >
    <form id="scope-form" class="flex flex-col gap-1 p-5" @submit.prevent="question.resolve(scope)">
      <label
        v-for="option in options(question.allowThis)"
        :key="option.value"
        class="flex h-10 cursor-pointer items-center gap-3 rounded-ui px-2 text-sm hover:bg-paper"
      >
        <input
          v-model="scope"
          type="radio"
          name="scope"
          :value="option.value"
          class="size-4 accent-[var(--btn)]"
          :data-autofocus="scope === option.value || undefined"
        />
        {{ option.label }}
      </label>
    </form>
    <template #footer>
      <button type="button" :class="button({ variant: 'secondary' })" @click="cancel">
        Cancel
      </button>
      <button
        type="submit"
        form="scope-form"
        :class="button({ variant: question.action === 'delete' ? 'danger' : 'primary' })"
        data-testid="scope-confirm"
      >
        {{ question.action === 'save' ? 'Save' : 'Delete' }}
      </button>
    </template>
  </Modal>

  <Modal
    v-else-if="question?.kind === 'confirm'"
    :title="question.title"
    width="400px"
    @close="cancel"
  >
    <p class="p-5 text-sm leading-[1.6] text-pretty text-ink-2">{{ question.message }}</p>
    <template #footer>
      <button type="button" :class="button({ variant: 'secondary' })" @click="cancel">
        Cancel
      </button>
      <button
        type="button"
        data-autofocus
        :class="button({ variant: question.danger ? 'danger' : 'primary' })"
        @click="question.resolve(true)"
      >
        {{ question.confirmLabel }}
      </button>
    </template>
  </Modal>
</template>
