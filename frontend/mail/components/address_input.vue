<script setup lang="ts">
/**
 * An address line (To, Cc, Bcc) that suggests people you've written to or
 * heard from as you type the address after the last comma.
 */
import { ref, useId } from 'vue'
import { formatAddress, type Address } from '@shared/mail/addresses'
import { mail } from '~/mail/lib/mail'

const model = defineModel<string>({ required: true })
defineProps<{ name: string; invalid?: boolean; inputClass: string; testid?: string }>()

const id = useId()
const input = ref<HTMLInputElement | null>(null)
const suggestions = ref<Address[]>([])
const active = ref(0)
let timer: ReturnType<typeof setTimeout> | undefined
let asked = 0

/** The part being typed: after the last comma (outside quotes). */
function lastPart(value: string) {
  let inQuotes = false
  let start = 0
  for (const [i, char] of value.split('').entries()) {
    if (char === '"') inQuotes = !inQuotes
    if (char === ',' && !inQuotes) start = i + 1
  }
  return { start, text: value.slice(start).trim() }
}

function onInput() {
  clearTimeout(timer)
  const { text } = lastPart(model.value)
  if (text.length < 2) {
    suggestions.value = []
    return
  }
  timer = setTimeout(async () => {
    const mine = ++asked
    const found = await mail.contacts(text).catch(() => [])
    if (mine !== asked) return
    const typed = model.value.toLowerCase()
    suggestions.value = found.filter((a) => !typed.includes(a.address.toLowerCase())).slice(0, 6)
    active.value = 0
  }, 150)
}

function pick(address: Address) {
  const { start } = lastPart(model.value)
  const before = model.value.slice(0, start).trimEnd()
  model.value = `${before ? `${before} ` : ''}${formatAddress(address)}, `
  suggestions.value = []
  input.value?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (!suggestions.value.length) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const by = event.key === 'ArrowDown' ? 1 : -1
    active.value = (active.value + by + suggestions.value.length) % suggestions.value.length
  } else if (event.key === 'Enter' || event.key === 'Tab') {
    event.preventDefault()
    pick(suggestions.value[active.value])
  } else if (event.key === 'Escape') {
    event.stopPropagation()
    suggestions.value = []
  }
}

function onBlur() {
  // Let a click on a suggestion land first.
  setTimeout(() => (suggestions.value = []), 150)
}

defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <div class="relative min-w-0 flex-1">
    <input
      ref="input"
      v-model="model"
      :name="name"
      autocomplete="off"
      role="combobox"
      :aria-expanded="suggestions.length > 0"
      :aria-controls="`${id}-list`"
      :aria-activedescendant="suggestions.length ? `${id}-${active}` : undefined"
      :class="[inputClass, 'w-full']"
      :aria-invalid="invalid ? 'true' : undefined"
      :data-testid="testid"
      @input="onInput"
      @keydown="onKeydown"
      @blur="onBlur"
    />
    <ul
      v-if="suggestions.length"
      :id="`${id}-list`"
      role="listbox"
      class="absolute top-full right-0 left-0 z-20 mt-1 overflow-hidden rounded-ui border border-line-2 bg-card py-1 shadow-lg"
      data-testid="address-suggestions"
    >
      <li
        v-for="(address, index) in suggestions"
        :id="`${id}-${index}`"
        :key="address.address"
        role="option"
        :aria-selected="index === active"
        class="cursor-pointer px-3 py-1.5 text-px-13.5 aria-selected:bg-[color-mix(in_oklab,var(--brand)_12%,var(--card))]"
        @mousedown.prevent="pick(address)"
      >
        <span class="text-ink">{{ address.name || address.address }}</span>
        <span v-if="address.name" class="ml-1.5 text-muted">{{ address.address }}</span>
      </li>
    </ul>
  </div>
</template>
