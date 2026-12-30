<script lang="ts">
/** Someone in the chat who can be paid. */
export type Payee = {
  id: string
  name: string
  /** The phone number or email we typed for them, if we did. */
  address: string | null
}
</script>

<script setup lang="ts">
/**
 * Fills in a Venmo payment to someone in the chat, then opens Venmo, where
 * it's confirmed. Nothing is sent to the chat or to our server, and we never
 * hear whether the payment was made.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { CircleDollarSign } from '@lucide/vue'
import { formatPhone, isE164 } from '@shared/phone'
import { VENMO_NOTE_MAX, venmoAmount, venmoLinks, venmoRecipient } from '@shared/venmo'
import { openVenmo } from '~/lib/native'
import { button, field } from '~/styles'

const props = defineProps<{ payees: Payee[] }>()
const emit = defineEmits<{ close: [] }>()

/** In a group, whoever is paid is always picked, never assumed. */
const chosen = ref(props.payees.length === 1 ? props.payees[0].id : '')
const payee = computed(() => props.payees.find((p) => p.id === chosen.value) ?? null)

const shown = (address: string) => (isE164(address) ? formatPhone(address) : address)
const recipient = ref('')
const amount = ref('')
const note = ref('')
/** Only once "Open Venmo" was pressed, so nothing is red while typing. */
const checked = ref(false)
const failed = ref(false)

// Never leaves the last person's address behind for the next one.
watch(chosen, () => (recipient.value = payee.value?.address ? shown(payee.value.address) : ''), {
  immediate: true,
})

const problems = computed(() => ({
  payee: payee.value ? null : 'Choose who to pay.',
  recipient: venmoRecipient(recipient.value)
    ? null
    : 'Enter a US phone number, an email or a Venmo username.',
  amount: venmoAmount(amount.value) ? null : 'Enter an amount, like 12.50.',
  note: note.value.trim() ? null : 'Venmo needs a note.',
}))
const problem = (name: keyof typeof problems.value) => (checked.value ? problems.value[name] : null)

const amountInput = ref<HTMLInputElement | null>(null)
const recipientInput = ref<HTMLInputElement | null>(null)
onMounted(() => {
  if (payee.value) (recipient.value ? amountInput : recipientInput).value?.focus()
})

async function pay() {
  checked.value = true
  failed.value = false
  const to = venmoRecipient(recipient.value)
  const sum = venmoAmount(amount.value)
  if (!payee.value || !to || !sum || problems.value.note) return
  // Straight from the tap: browsers only allow a new tab then.
  const opened = await openVenmo(
    venmoLinks({ recipient: to, amount: sum, note: note.value.trim() })
  )
  if (opened) emit('close')
  else failed.value = true
}
</script>

<template>
  <!-- At the top on phones, like the other panels, so the keyboard doesn't
       cover it. With more room, above the button that opens it. -->
  <form
    class="absolute top-14 right-3 z-30 max-h-[calc(100%-4rem)] w-[340px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-card border border-line-2 bg-card p-5 shadow-xl min-[721px]:top-auto min-[721px]:right-auto min-[721px]:bottom-full min-[721px]:mb-2 min-[721px]:max-h-[calc(100dvh-14rem)] min-[721px]:left-[max(1rem,calc(50%-380px))]"
    role="dialog"
    aria-label="Pay with Venmo"
    data-testid="venmo-panel"
    novalidate
    @submit.prevent="pay"
    @keydown.esc="emit('close')"
  >
    <h3 class="flex items-center gap-2 text-px-15 font-semibold">
      <CircleDollarSign :size="16" /> Pay with Venmo
    </h3>
    <p class="mt-1.5 text-px-13 text-pretty text-muted">
      You confirm the payment in Venmo. Chatter can't see whether it goes through.
    </p>
    <div v-if="payees.length > 1" :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="venmoPayee">Who to pay</label>
      <select
        id="venmoPayee"
        v-model="chosen"
        name="venmoPayee"
        :class="field.input"
        :aria-invalid="problem('payee') ? 'true' : 'false'"
      >
        <option value="" disabled>Choose someone</option>
        <option v-for="person in payees" :key="person.id" :value="person.id">
          {{ person.name }}
        </option>
      </select>
      <span v-if="problem('payee')" :class="field.error" role="alert">{{ problem('payee') }}</span>
    </div>
    <div v-if="payee" :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="venmoRecipient">
        {{ payees.length > 1 ? 'Phone, email or Venmo username' : `Pay ${payee.name} at` }}
      </label>
      <input
        id="venmoRecipient"
        ref="recipientInput"
        v-model="recipient"
        name="venmoRecipient"
        type="text"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        maxlength="254"
        placeholder="Phone, email or Venmo username"
        :class="field.input"
        :aria-invalid="problem('recipient') ? 'true' : 'false'"
        :aria-describedby="payee.address ? undefined : 'venmoRecipientHint'"
      />
      <span v-if="problem('recipient')" :class="field.error" role="alert">
        {{ problem('recipient') }}
      </span>
      <span v-if="!payee.address" id="venmoRecipientHint" :class="field.hint">
        Chatter fills this in only if you've typed their number or email before.
      </span>
    </div>
    <div :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="venmoAmount">Amount</label>
      <div class="relative">
        <span
          class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted"
          aria-hidden="true"
          >$</span
        >
        <input
          id="venmoAmount"
          ref="amountInput"
          v-model="amount"
          name="venmoAmount"
          type="text"
          inputmode="decimal"
          autocomplete="off"
          maxlength="12"
          placeholder="0.00"
          :class="[field.input, 'w-full pl-7']"
          :aria-invalid="problem('amount') ? 'true' : 'false'"
        />
      </div>
      <span v-if="problem('amount')" :class="field.error" role="alert">
        {{ problem('amount') }}
      </span>
    </div>
    <div :class="['mt-4', field.wrapper]">
      <label :class="field.label" for="venmoNote">Note</label>
      <input
        id="venmoNote"
        v-model="note"
        name="venmoNote"
        type="text"
        autocomplete="off"
        :maxlength="VENMO_NOTE_MAX"
        placeholder="What's it for?"
        :class="field.input"
        :aria-invalid="problem('note') ? 'true' : 'false'"
        aria-describedby="venmoNoteHint"
      />
      <span v-if="problem('note')" :class="field.error" role="alert">{{ problem('note') }}</span>
      <span id="venmoNoteHint" :class="field.hint">
        Goes to Venmo, not to this chat. Your Venmo privacy settings decide who else sees it.
      </span>
    </div>
    <p v-if="failed" :class="['mt-3', field.error]" role="alert">
      Couldn't open Venmo. Please try again.
    </p>
    <div class="mt-4 flex flex-wrap gap-2">
      <button type="submit" :class="button({ size: 'sm' })" data-testid="venmo-open">
        Open Venmo
      </button>
      <button
        type="button"
        :class="button({ variant: 'ghost', size: 'sm' })"
        @click="emit('close')"
      >
        Cancel
      </button>
    </div>
  </form>
</template>
