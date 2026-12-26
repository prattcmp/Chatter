<script setup lang="ts">
/**
 * "To:" chips at the top of the chat. Type an email, a phone number or an
 * @username and press Enter (or comma) to add someone, or pick a contact; × removes a
 * chip. The page reacts to changes by opening the existing chat with exactly
 * these people, or starting a new draft.
 *
 * Phone numbers can be punctuated any way, and without a country code count
 * as `phoneCountry`'s. The chip shows the whole number, so a wrong guess is
 * visible before anything is sent. A username needs its @, so a name typed
 * alone still looks through contacts.
 *
 * On small screens the text box hides once someone is added, until the bar
 * or its + is tapped. It stays focusable, so that tap opens the keyboard.
 *
 * Suggestions come only from people who use their account name with you,
 * and are looked up in this browser: this never searches other users.
 */
import { computed, ref } from 'vue'
import { Plus, X } from '@lucide/vue'
import { type Chip, type ChatPageProps, EMAIL_PATTERN, initialsOf } from '~/lib/chat'
import { formatPhone, isUnsupportedPhone, looksLikePhone, normalizePhone } from '@shared/phone'
import { isUsernameAddress, usernameAddress, usernameProblem } from '@shared/username'

const props = defineProps<{
  modelValue: Chip[]
  contacts: Chip[]
  own: string[]
  phoneCountry: ChatPageProps['phoneCountry']
  disabled?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [Chip[]] }>()

const input = ref('')
const inputEl = ref<HTMLInputElement | null>(null)
/** Why the typed text can't be added, if it can't. */
const invalid = ref<string | null>(null)
const highlighted = ref(0)

/** Whether small screens can hide the text box: someone's added, and nothing's half typed. */
const collapsible = computed(() => props.modelValue.length > 0 && !input.value && !invalid.value)

const suggestions = computed(() => {
  const query = input.value.trim().toLowerCase()
  if (!query) return []
  const taken = new Set(props.modelValue.map((r) => r.token))
  return props.contacts
    .filter((c) => !taken.has(c.token) && c.label.toLowerCase().includes(query))
    .slice(0, 6)
})

function add(recipient: Chip) {
  if (props.modelValue.some((r) => r.token === recipient.token)) return
  emit('update:modelValue', [...props.modelValue, recipient])
  input.value = ''
  invalid.value = null
  highlighted.value = 0
  if (window.matchMedia('(max-width: 720px)').matches) inputEl.value?.blur()
}

/** An email, phone number or @username as a chip, or null if it's none of them. */
function addressFrom(text: string): Chip | null {
  const username = usernameAddress(text)
  if (username) return { kind: 'address', token: username, label: username }
  if (EMAIL_PATTERN.test(text)) {
    const email = text.toLowerCase()
    return { kind: 'address', token: email, label: email }
  }
  const phone = normalizePhone(text, props.phoneCountry)
  return phone ? { kind: 'address', token: phone, label: formatPhone(phone) } : null
}

function commitInput() {
  const text = input.value.trim().replace(/,$/, '')
  if (!text) return
  const address = addressFrom(text)
  if (suggestions.value.length && !address) {
    const pick = suggestions.value[highlighted.value] ?? suggestions.value[0]
    add(pick)
    return
  }
  if (!address) {
    invalid.value = isUsernameAddress(text)
      ? `That isn't a username. ${usernameProblem(text)}`
      : isUnsupportedPhone(text, props.phoneCountry)
        ? 'Only US and Canadian numbers work for now.'
        : looksLikePhone(text)
          ? props.phoneCountry === 'US' || props.phoneCountry === 'CA'
            ? "That phone number isn't valid. Check the digits."
            : 'Include the country code, like +1 555 123 4567.'
          : 'Enter a full email address, phone number or @username.'
    return
  }
  if (props.own.includes(address.token)) {
    invalid.value = "That's you."
    return
  }
  add(address)
}

function remove(token: string) {
  emit(
    'update:modelValue',
    props.modelValue.filter((r) => r.token !== token)
  )
  inputEl.value?.focus()
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ',' || (event.key === 'Tab' && input.value.trim())) {
    event.preventDefault()
    commitInput()
  } else if (event.key === 'Backspace' && !input.value && props.modelValue.length) {
    remove(props.modelValue[props.modelValue.length - 1].token)
  } else if (event.key === 'ArrowDown' && suggestions.value.length) {
    event.preventDefault()
    highlighted.value = (highlighted.value + 1) % suggestions.value.length
  } else if (event.key === 'ArrowUp' && suggestions.value.length) {
    event.preventDefault()
    highlighted.value =
      (highlighted.value - 1 + suggestions.value.length) % suggestions.value.length
  } else {
    invalid.value = null
  }
}
</script>

<template>
  <div
    class="relative flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-2"
    @click="inputEl?.focus()"
  >
    <span class="mr-0.5 text-px-13 text-muted">To:</span>
    <span
      v-for="recipient in modelValue"
      :key="recipient.token"
      class="inline-flex h-7 max-w-[240px] items-center gap-1 rounded-full border border-line-2 bg-card pr-1 pl-2.5 text-px-13 text-ink"
      data-testid="recipient-chip"
    >
      <span class="truncate">{{ recipient.label }}</span>
      <button
        v-if="!disabled"
        type="button"
        class="grid size-5 cursor-pointer place-items-center rounded-full text-muted hover:bg-paper hover:text-ink"
        :aria-label="`Remove ${recipient.label}`"
        @click.stop="remove(recipient.token)"
      >
        <X :size="12" />
      </button>
    </span>
    <input
      v-if="!disabled"
      ref="inputEl"
      v-model="input"
      name="recipient"
      type="text"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      :placeholder="modelValue.length ? 'Add someone' : 'Email, phone number or @username'"
      aria-label="Add a recipient by email, phone number or @username"
      :aria-invalid="invalid ? 'true' : 'false'"
      :class="[
        'peer h-7 min-w-[160px] flex-1 bg-transparent text-sm text-ink pointer-coarse:text-touch outline-none placeholder:text-subtle aria-invalid:text-danger',
        collapsible && 'max-[720px]:not-focus:sr-only max-[720px]:not-focus:min-w-0',
      ]"
      @keydown="onKeydown"
      @blur="addressFrom(input.trim()) && commitInput()"
    />
    <button
      v-if="!disabled && collapsible"
      type="button"
      class="hidden size-7 cursor-pointer place-items-center rounded-full text-muted hover:bg-paper hover:text-ink max-[720px]:peer-not-focus:grid"
      aria-label="Add someone"
      @click.stop="inputEl?.focus()"
    >
      <Plus :size="14" />
    </button>
    <span v-if="invalid" class="w-full text-px-12 text-danger" data-testid="recipient-error">{{
      invalid
    }}</span>

    <ul
      v-if="suggestions.length"
      class="absolute top-full left-6 z-20 mt-1 w-[260px] overflow-hidden rounded-ui border border-line-2 bg-card py-1 shadow-lg"
      role="listbox"
    >
      <li
        v-for="(contact, index) in suggestions"
        :key="contact.token"
        role="option"
        :aria-selected="index === highlighted"
        :class="[
          'flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm',
          index === highlighted ? 'bg-paper' : '',
        ]"
        @mousedown.prevent="add(contact)"
      >
        <span
          class="grid size-6 place-items-center rounded-full bg-paper text-px-10 font-semibold"
          >{{ initialsOf(contact.label) }}</span
        >
        {{ contact.label }}
      </li>
    </ul>
  </div>
</template>
