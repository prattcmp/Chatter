<script setup lang="ts">
/**
 * A menu of times (components/dropdown_menu.vue): snooze until, or send at.
 * The usual choices, each with its day and time, then a date and time to
 * pick.
 */
import { ref } from 'vue'
import DropdownMenu from '~/mail/components/dropdown_menu.vue'
import { toLocalInput, whenChoices, whenLabel } from '~/mail/lib/when'
import { button, menuItem } from '~/styles'

const props = withDefaults(
  defineProps<{
    purpose: 'snooze' | 'send'
    label: string
    buttonClass: string
    testid?: string
    align?: 'start' | 'end'
    disabled?: boolean
  }>(),
  { testid: undefined, align: 'start', disabled: false }
)
const emit = defineEmits<{ pick: [at: Date] }>()

const menu = ref<InstanceType<typeof DropdownMenu> | null>(null)
const custom = ref(toLocalInput(new Date(Date.now() + 24 * 60 * 60 * 1000)))
const customError = ref('')
const now = () => toLocalInput(new Date(Date.now() + 60_000))

function pick(at: Date, close: () => void) {
  close()
  emit('pick', at)
}

function pickCustom(close: () => void) {
  const at = new Date(custom.value)
  if (!custom.value || Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
    customError.value = 'Pick a time in the future.'
    return
  }
  customError.value = ''
  pick(at, close)
}

function toggle() {
  menu.value?.toggle()
}
defineExpose({ toggle })
</script>

<template>
  <DropdownMenu
    ref="menu"
    :label="label"
    :button-class="buttonClass"
    :testid="testid"
    :align="align"
    :disabled="disabled"
  >
    <template #trigger><slot /></template>
    <template #default="{ close }">
      <p class="px-3 pt-1.5 pb-1 text-px-12 font-semibold text-muted">{{ label }}</p>
      <button
        v-for="choice in whenChoices(props.purpose)"
        :key="choice.key"
        type="button"
        role="menuitem"
        :class="[menuItem, 'justify-between']"
        :data-testid="testid ? `${testid}-${choice.key}` : undefined"
        @click="pick(choice.at, close)"
      >
        <span>{{ choice.label }}</span>
        <span class="text-px-12 text-subtle">{{ whenLabel(choice.at) }}</span>
      </button>
      <form
        class="mt-1 flex flex-col gap-2 border-t border-line px-3 pt-2.5 pb-2"
        @submit.prevent="pickCustom(close)"
      >
        <label class="flex flex-col gap-1 text-px-12 font-semibold text-muted">
          Pick a date and time
          <input
            v-model="custom"
            type="datetime-local"
            :min="now()"
            class="h-8 rounded-ui border border-line-2 bg-field px-2 text-px-13 font-normal text-ink focus:border-brand focus:outline-none"
            :data-testid="testid ? `${testid}-custom` : undefined"
          />
        </label>
        <p v-if="customError" class="text-px-12 text-danger">{{ customError }}</p>
        <button
          type="submit"
          :class="button({ size: 'sm' })"
          :data-testid="testid ? `${testid}-custom-save` : undefined"
        >
          {{ purpose === 'snooze' ? 'Snooze' : 'Schedule' }}
        </button>
      </form>
    </template>
  </DropdownMenu>
</template>
