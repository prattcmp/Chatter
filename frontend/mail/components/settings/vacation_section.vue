<script setup lang="ts">
/**
 * The vacation auto-reply: while it's on (between the dates, if set), people
 * who write to you get this message back, once every few days each.
 *
 * Who sends it depends on the mailbox:
 * - Always on: the Chatter server (app/services/mail/vacation_service.ts),
 *   with one message for all of them;
 * - Private, Gmail or Microsoft 365: they have one of their own, which this
 *   device sets (shared/mail/device/vacation.ts). The Chatter server hears
 *   nothing of it;
 * - Private, anyone else's: nobody but the Chatter server could, so it gets
 *   the mailbox's sign-in until the last day, if its owner agrees
 *   (app/services/mail/mail_responders.ts). The mailbox stays Private.
 */
import { computed, reactive, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import TextField from '~/mail/components/text_field.vue'
import { appState } from '~/mail/lib/app_state'
import { allowVacationHere, signedInHere, vacationHere } from '~/mail/lib/device_mail'
import { ApiError } from '~/mail/lib/http'
import {
  accounts as accountsApi,
  type MailAccount,
  type Responder,
  type Vacation,
  responders,
  vacation as vacationApi,
} from '~/mail/lib/mail'
import { toLocalInput, whenLabel } from '~/mail/lib/when'
import { button, field } from '~/styles'

const NOTHING = {
  enabled: false,
  startsAt: '',
  endsAt: '',
  subject: '',
  body: '',
  contactsOnly: false,
}
const form = reactive({ ...NOTHING })
const loaded = ref(false)
const busy = ref(false)
const problem = ref<string | null>(null)
const errors = ref<Record<string, string>>({})

const local = (iso: string | null) => (iso ? toLocalInput(new Date(iso)) : '')
const iso = (value: string) => (value ? new Date(value).toISOString() : null)

/* ------------------------------- Whose reply ------------------------------- */

const mailboxes = computed(() => appState.mail?.accounts ?? [])
const alwaysOn = computed(() => mailboxes.value.filter((one) => !one.private))

/**
 * 'server': one reply for every mailbox that's Always on. Or a mailbox's id:
 * an Always on one's own (in place of that one while it's on), or a Private one's.
 * Those kept on this computer have the one for all of them.
 */
const targets = computed(() => [
  ...(alwaysOn.value.length || !mailboxes.value.length
    ? [{ id: 'server' as const, label: 'All mailboxes that are Always on' }]
    : []),
  ...alwaysOn.value
    .filter((one) => !one.local)
    .map(({ id, label }) => ({ id, label: `${label} only` })),
  ...mailboxes.value.filter((one) => one.private).map(({ id, label }) => ({ id, label })),
])
const target = ref<'server' | number>('server')
watch(
  targets,
  (now) => {
    if (!now.some(({ id }) => id === target.value)) target.value = now[0].id
  },
  { immediate: true }
)

const mailbox = computed(() => mailboxes.value.find((one) => one.id === target.value) ?? null)
/** An Always on mailbox's own reply: the server sends it, in place of the one for all. */
const ownAlwaysOn = computed(() => mailbox.value !== null && !mailbox.value.private)
/** Gmail or Microsoft 365, for a Private mailbox there: they send it themselves. */
const provider = computed(() => {
  if (!mailbox.value?.private) return null
  const its = mailbox.value.provider
  return its === 'google' || its === 'microsoft' ? its : null
})
const providerName = computed(() => (provider.value === 'google' ? 'Gmail' : 'Microsoft'))
const here = computed(() => mailbox.value !== null && signedInHere(mailbox.value.id))
/** A Private mailbox whose provider has none: the server has to send it. */
const byServer = computed(() => !provider.value && Boolean(mailbox.value?.private))
/** What it has now for that. */
const responder = ref<Responder | null>(null)
/** The provider wants to hear once more that Chatter may change it. */
const asks = ref(false)

/* ---------------------------------- Loading --------------------------------- */

function show(saved: Vacation) {
  Object.assign(form, saved, { startsAt: local(saved.startsAt), endsAt: local(saved.endsAt) })
  loaded.value = true
}

function showResponder(now: Responder | null) {
  responder.value = now
  if (now) show({ ...now, enabled: true, contactsOnly: false })
  loaded.value = true
}

async function load() {
  const asked = target.value
  Object.assign(form, NOTHING)
  loaded.value = false
  asks.value = false
  responder.value = null
  agreeing.value = false
  problem.value = null
  errors.value = {}
  if (provider.value && !here.value) return
  try {
    if (byServer.value) {
      const now = await responders.show(mailbox.value!.emailAddress!)
      if (target.value === asked) showResponder(now)
      return
    }
    if (!provider.value) {
      const saved = await vacationApi.show(ownAlwaysOn.value ? mailbox.value!.id : undefined)
      if (target.value === asked) show(saved)
      return
    }
    const now = await vacationHere(mailbox.value!.id)
    if (target.value !== asked) return
    asks.value = !now.allowed
    if (now.problem) problem.value = now.problem
    else if (now.vacation) show(now.vacation)
  } catch (error) {
    if (target.value === asked) problem.value = (error as Error).message
  }
}

async function allow() {
  busy.value = true
  try {
    const { id, emailAddress } = mailbox.value!
    if (await allowVacationHere(id, provider.value!, emailAddress!)) await load()
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    busy.value = false
  }
}

/* ----------------------- The server's, for its dates ---------------------- */

const agreeing = ref(false)
const servers = reactive({ imapHost: '', smtpHost: '', user: '', password: '' })
let account: MailAccount | null = null

/** What it would get, to look over and agree to. */
async function askFirst() {
  const { id, emailAddress } = mailbox.value!
  const list = await accountsApi.list()
  account = list.find((one) => one.id === id) ?? null
  servers.imapHost ||= account?.imapHost ?? ''
  servers.smtpHost ||= account?.smtpHost ?? ''
  servers.user ||= account?.imapUsername ?? emailAddress ?? ''
  agreeing.value = true
}

async function saveResponder(vacation: Vacation) {
  if (vacation.enabled) {
    if (!agreeing.value) return askFirst()
    showResponder(await responders.save(account!, servers, vacation))
    agreeing.value = false
  } else {
    if (responder.value) await responders.remove(responder.value.id)
    responder.value = null
  }
  saidSo(vacation.enabled)
}

watch(target, () => void load(), { immediate: true })

/* ---------------------------------- Saving --------------------------------- */

function filled(): Vacation {
  return { ...form, startsAt: iso(form.startsAt), endsAt: iso(form.endsAt) }
}

/** What the server says about its own, for the others. */
function wrong(vacation: Vacation) {
  const found: Record<string, string> = {}
  const { enabled, startsAt, endsAt, body } = vacation
  if (enabled && !body.trim()) found.body = 'Write the message people get back.'
  if (startsAt && endsAt && endsAt <= startsAt) {
    found.endsAt = 'The end has to be after the start.'
  }
  if (enabled && startsAt && !endsAt && provider.value === 'microsoft') {
    found.endsAt = 'Microsoft needs a last day too, if there’s a first one.'
  }
  if (enabled && byServer.value && !endsAt) {
    found.endsAt = 'Pick a last day: the server deletes the sign-in then.'
  }
  if (enabled && endsAt && Date.parse(endsAt) <= Date.now()) found.endsAt = 'That’s over already.'
  errors.value = found
  return Object.keys(found).length > 0
}

const saidSo = (on: boolean) =>
  toast.success(on ? 'Vacation reply is on.' : 'Vacation reply is off.')

async function save() {
  const vacation = filled()
  if (wrong(vacation)) return
  busy.value = true
  try {
    if (provider.value) {
      const now = await vacationHere(mailbox.value!.id, vacation)
      asks.value = !now.allowed
      if (now.problem) throw new Error(now.problem)
      if (now.vacation) show(now.vacation)
      if (now.allowed) saidSo(vacation.enabled)
      return
    }
    if (byServer.value) return await saveResponder(vacation)
    const saved = await vacationApi.save(
      vacation,
      ownAlwaysOn.value ? mailbox.value!.id : undefined
    )
    form.startsAt = local(saved.startsAt)
    saidSo(saved.enabled)
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) errors.value = error.fields
    else toast.error((error as Error).message)
  } finally {
    servers.password = ''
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
      <template v-if="provider">
        While you're away, people who write to you get this message back. {{ providerName }} sends
        it, also while your devices are off, and decides who gets it and how often. The Chatter
        server isn't told.
      </template>
      <template v-else>
        While you're away, people who write to you get this message back, at most once every 4 days
        each, from the account they wrote to. Mailing lists, automatic mail and mail you were only
        copied on in secret (Bcc) don't get it.
      </template>
    </p>
    <div v-if="targets.length > 1" :class="['mt-4', field.wrapper]">
      <label for="vacation-mailbox" :class="field.label">For</label>
      <select
        id="vacation-mailbox"
        v-model="target"
        :class="field.input"
        data-testid="vacation-mailbox"
      >
        <option v-for="one in targets" :key="one.id" :value="one.id">{{ one.label }}</option>
      </select>
    </div>

    <p
      v-if="ownAlwaysOn && loaded"
      class="mt-3 text-px-13 text-muted"
      data-testid="vacation-own-note"
    >
      While this is on, {{ mailbox?.label }} sends this reply instead of the one for all mailboxes.
      Turned off, it sends that one again.
    </p>
    <p
      v-else-if="target === 'server' && targets.length > 1 && loaded"
      class="mt-3 text-px-13 text-muted"
    >
      A mailbox with a reply of its own turned on sends that one instead.
    </p>

    <p
      v-if="provider && !here"
      class="mt-4 text-px-13.5 text-muted"
      data-testid="vacation-elsewhere"
    >
      To change it, open Chatter's iPhone or computer app on a device that's signed in to this
      mailbox, or go to {{ providerName }}'s own settings.
    </p>
    <div v-else-if="asks" class="mt-4" data-testid="vacation-asks">
      <p class="text-px-13.5">
        {{ provider === 'google' ? 'Google' : 'Microsoft' }} asks you to sign in once more, so that
        Chatter on this device may change your mailbox's settings.
      </p>
      <button
        type="button"
        :class="['mt-3', button({ size: 'sm' })]"
        :disabled="busy"
        data-testid="vacation-allow"
        @click="allow"
      >
        Continue with {{ provider === 'google' ? 'Google' : 'Microsoft' }}
      </button>
    </div>
    <p v-else-if="problem" class="mt-4 text-px-13.5 text-danger" data-testid="vacation-problem">
      {{ problem.charAt(0).toUpperCase() + problem.slice(1) }}
    </p>
    <p v-else-if="!loaded" class="mt-4 text-px-13.5 text-muted">Loading…</p>
    <template v-else>
      <p v-if="responder" class="mt-4 text-px-13.5 font-medium" data-testid="vacation-until">
        The Chatter server has the sign-in for {{ responder.address }} until
        {{ whenLabel(responder.endsAt) }}, or until you turn the reply off.
      </p>
      <p v-if="responder?.problem" class="mt-1 text-px-13 text-danger">
        It couldn't look for new mail the last time: {{ responder.problem }}
      </p>
      <div class="mt-4 flex flex-col gap-4">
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
            <label for="vacation-end" :class="field.label">
              Last day{{ byServer ? '' : ' (optional)' }}
            </label>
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
          v-if="provider !== 'microsoft'"
          v-model="form.subject"
          label="Subject (optional)"
          name="vacationSubject"
          :placeholder="provider ? '' : 'Auto: and the subject of their message'"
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
        <label v-if="!byServer" class="flex items-center gap-2 text-px-13.5">
          <input v-model="form.contactsOnly" type="checkbox" :class="check" />
          {{
            provider
              ? 'Only send it to my contacts'
              : "Only send it to people I've written to before"
          }}
        </label>
      </div>
    </template>

    <div
      v-if="agreeing && loaded"
      class="mt-5 flex flex-col gap-3 rounded-lg border border-line px-4 py-3"
      data-testid="vacation-agree"
    >
      <h3 class="text-sm font-medium">The Chatter server has to send this one</h3>
      <p class="text-px-13">
        Your mail provider has no vacation reply that Chatter could turn on. So the server signs in
        to {{ mailbox?.label }} itself until {{ whenLabel(iso(form.endsAt)!) }}, reads who each new
        message is from and where to reply, and sends your message there.
      </p>
      <p class="text-px-13 font-medium">
        It gets the mailbox's sign-in for that, which could open the whole mailbox. It only reads
        the lines at the top of new mail, such as who wrote, to whom and the subject, and keeps none
        of them. Your vacation message is kept there too.
      </p>
      <p class="text-px-13">
        On the last day, or once you turn the reply off, the server deletes the sign-in and your
        message.
      </p>
      <div class="grid gap-3 min-[560px]:grid-cols-2">
        <TextField v-model="servers.imapHost" label="Incoming server" name="vacationImapHost" />
        <TextField
          v-model="servers.smtpHost"
          label="Outgoing server"
          hint="With another port than usual, add it: smtp.example.com:587."
          name="vacationSmtpHost"
        />
      </div>
      <TextField v-model="servers.user" label="User name" name="vacationUser" autocomplete="off" />
      <TextField
        v-model="servers.password"
        label="The mailbox's password"
        name="vacationPassword"
        type="password"
        autocomplete="off"
        hint="Often an app password. It's asked for because your devices never hand over theirs."
      />
    </div>

    <div class="mt-5 flex flex-wrap gap-2">
      <button
        type="submit"
        :class="button({ size: 'sm' })"
        :disabled="
          busy ||
          !loaded ||
          (agreeing && (!servers.password || !servers.imapHost || !servers.smtpHost))
        "
        data-testid="vacation-save"
      >
        {{ agreeing ? 'Agree and turn it on' : 'Save' }}
      </button>
      <button
        v-if="agreeing"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        :disabled="busy"
        @click="agreeing = false"
      >
        Cancel
      </button>
    </div>
  </form>
</template>
