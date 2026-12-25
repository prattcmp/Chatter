<script setup lang="ts">
/**
 * The vacation auto-reply: while it's on (between the dates, if set), people
 * who write to you get this message back, once every few days each. Lists,
 * robots and other auto-replies don't (app/services/vacation_service.ts).
 */
import { onMounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import TextField from '~/mail/components/text_field.vue'
import { ApiError } from '~/mail/lib/http'
import { vacation as vacationApi } from '~/mail/lib/mail'
import { toLocalInput } from '~/mail/lib/when'
import { button, field } from '~/styles'

const form = reactive({
  enabled: false,
  startsAt: '',
  endsAt: '',
  subject: '',
  body: '',
  contactsOnly: false,
})
const loaded = ref(false)
const busy = ref(false)
const errors = ref<Record<string, string>>({})

const local = (iso: string | null) => (iso ? toLocalInput(new Date(iso)) : '')
const iso = (value: string) => (value ? new Date(value).toISOString() : null)

onMounted(async () => {
  try {
    const saved = await vacationApi.show()
    Object.assign(form, {
      enabled: saved.enabled,
      startsAt: local(saved.startsAt),
      endsAt: local(saved.endsAt),
      subject: saved.subject,
      body: saved.body,
      contactsOnly: saved.contactsOnly,
    })
    loaded.value = true
  } catch (error) {
    toast.error((error as Error).message)
  }
})

async function save() {
  busy.value = true
  errors.value = {}
  try {
    const saved = await vacationApi.save({
      enabled: form.enabled,
      startsAt: iso(form.startsAt),
      endsAt: iso(form.endsAt),
      subject: form.subject,
      body: form.body,
      contactsOnly: form.contactsOnly,
    })
    form.startsAt = local(saved.startsAt)
    toast.success(saved.enabled ? 'Vacation reply is on.' : 'Vacation reply is off.')
  } catch (error) {
    if (error instanceof ApiError) errors.value = error.fields
    else toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}

const section = 'rounded-card border border-line bg-card p-6'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <form :class="section" data-testid="vacation-setting" @submit.prevent="save">
    <h2 class="font-semibold">Vacation reply</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      While you're away, people who write to you get this message back, at most once every 4 days
      each, from the account they wrote to. Mailing lists, automatic mail and mail you were only
      copied on in secret (Bcc) don't get it.
    </p>
    <p v-if="!loaded" class="mt-4 text-px-13.5 text-muted">Loading…</p>
    <div v-else class="mt-4 flex flex-col gap-4">
      <label class="flex items-center gap-2 text-px-13.5 font-medium">
        <input
          v-model="form.enabled"
          type="checkbox"
          :class="check"
          data-testid="vacation-enabled"
        />
        Send a vacation reply
      </label>
      <div class="grid gap-4 min-[560px]:grid-cols-2">
        <div :class="field.wrapper">
          <label for="vacation-start" :class="field.label">First day (optional)</label>
          <input
            id="vacation-start"
            v-model="form.startsAt"
            type="datetime-local"
            :class="field.input"
          />
        </div>
        <div :class="field.wrapper">
          <label for="vacation-end" :class="field.label">Last day (optional)</label>
          <input
            id="vacation-end"
            v-model="form.endsAt"
            type="datetime-local"
            :class="field.input"
          />
          <p v-if="errors.endsAt" :class="field.error">{{ errors.endsAt }}</p>
        </div>
      </div>
      <TextField
        v-model="form.subject"
        label="Subject (optional)"
        name="vacationSubject"
        placeholder="Auto: and the subject of their message"
      />
      <div :class="field.wrapper">
        <label for="vacation-body" :class="field.label">Message</label>
        <textarea
          id="vacation-body"
          v-model="form.body"
          rows="5"
          :class="[field.input, 'h-auto py-2 leading-relaxed']"
          placeholder="I'm away until January 5 and will reply when I'm back."
          data-testid="vacation-body"
        />
        <p v-if="errors.body" :class="field.error">{{ errors.body }}</p>
      </div>
      <label class="flex items-center gap-2 text-px-13.5">
        <input v-model="form.contactsOnly" type="checkbox" :class="check" />
        Only send it to people I've written to before
      </label>
    </div>
    <button
      type="submit"
      :class="['mt-5', button({ size: 'sm' })]"
      :disabled="busy || !loaded"
      data-testid="vacation-save"
    >
      Save
    </button>
  </form>
</template>
