<script setup lang="ts">
/**
 * Settings → Email → Accounts, in the desktop app only: the Proton bridge
 * on this computer (desktop/src/proton.ts). Proton accounts signed in here
 * are served to this computer's mail apps (Apple Mail, Thunderbird,
 * Outlook) over IMAP and SMTP on 127.0.0.1. None of it goes through the
 * Chatter server.
 */
import { onMounted, reactive, ref } from 'vue'
import { toast } from 'vue-sonner'
import { Plus, Trash2 } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import { desktop } from '~/lib/desktop'
import { button, field } from '~/styles'

type Status = Exclude<Awaited<ReturnType<DesktopProtonBridge['status']>>, null | { error: string }>

const bridge = desktop!.proton!
const status = ref<Status | null>(null)
const problem = ref('')
const adding = ref(false)
const busy = ref(false)
const error = ref('')
const step = ref<'credentials' | 'totp' | 'mailbox-password'>('credentials')
const loginId = ref<string | null>(null)
const form = reactive({ username: '', password: '', code: '', mailboxPassword: '' })
const shown = ref<string | null>(null)

async function load() {
  const result = await bridge.status()
  if (result && 'error' in result) problem.value = result.error
  else status.value = result
}
onMounted(load)

async function next() {
  busy.value = true
  error.value = ''
  try {
    const result =
      step.value === 'credentials'
        ? await bridge.login(form.username.trim(), form.password)
        : await bridge.continue(
            loginId.value!,
            step.value === 'totp' ? { totp: form.code } : { mailboxPassword: form.mailboxPassword }
          )
    form.password = form.mailboxPassword = form.code = ''
    if (result.error) {
      error.value = result.error
      if (!result.loginId) step.value = 'credentials'
      return
    }
    loginId.value = result.loginId
    if (result.step === 'done') {
      adding.value = false
      step.value = 'credentials'
      toast.success('Added. Its mail is syncing; add it to your mail app below.')
      await load()
    } else if (result.step) step.value = result.step
  } finally {
    busy.value = false
  }
}

async function cancel() {
  if (loginId.value) await bridge.cancel(loginId.value)
  loginId.value = null
  step.value = 'credentials'
  error.value = ''
  adding.value = false
}

async function remove(id: string, email: string) {
  if (
    !window.confirm(`Remove ${email} from this computer? Mail apps using it stop getting its mail.`)
  )
    return
  await bridge.remove(id)
  await load()
}

const section = 'rounded-card border border-line bg-card p-6'
</script>

<template>
  <section :class="section" data-testid="desktop-bridge-section">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h2 class="font-semibold">Proton Mail on this computer</h2>
        <p class="mt-1 text-px-13.5 text-muted">
          Use your Proton accounts in this computer's mail apps (Apple Mail, Thunderbird, Outlook).
          Chatter decrypts the mail here, while it's running; nothing goes through the Chatter
          server. Proton only lets some apps and plans use this, so it may say no.
        </p>
      </div>
      <button
        v-if="!adding"
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        @click="adding = true"
      >
        <Plus :size="15" /> Add
      </button>
    </div>

    <p v-if="problem" class="mt-4 text-px-13.5 text-danger">{{ problem }}</p>

    <form v-if="adding" class="mt-5 flex flex-col gap-4" @submit.prevent="next">
      <template v-if="step === 'credentials'">
        <TextField
          v-model="form.username"
          label="Proton address or username"
          name="desktopProtonUsername"
          autocomplete="username"
          required
        />
        <TextField
          v-model="form.password"
          label="Password"
          name="desktopProtonPassword"
          type="password"
          autocomplete="current-password"
          required
        />
      </template>
      <TextField
        v-else-if="step === 'totp'"
        v-model="form.code"
        label="Code from your authenticator app"
        name="desktopProtonCode"
        autocomplete="one-time-code"
        required
      />
      <TextField
        v-else
        v-model="form.mailboxPassword"
        label="Mailbox password"
        name="desktopProtonMailboxPassword"
        type="password"
        required
      />
      <p v-if="error" :class="[field.hint, 'text-danger']" role="alert">{{ error }}</p>
      <div class="flex gap-3">
        <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">
          {{ busy ? 'Signing in…' : step === 'credentials' ? 'Sign in' : 'Continue' }}
        </button>
        <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="cancel">
          Cancel
        </button>
      </div>
    </form>

    <ul v-if="status && status.accounts.length" class="mt-4 flex flex-col divide-y divide-line">
      <li v-for="account in status.accounts" :key="account.id" class="py-3">
        <div class="flex items-center gap-3">
          <div class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{{ account.email }}</span>
            <span class="block truncate text-px-12.5 text-muted">
              <template v-if="account.connected">{{ account.messages }} messages synced</template>
              <template v-else>Connecting…</template>
              <span v-if="account.error" class="text-danger"> · {{ account.error }}</span>
            </span>
          </div>
          <button
            type="button"
            :class="button({ variant: 'ghost', size: 'sm' })"
            @click="shown = shown === account.id ? null : account.id"
          >
            Mail app settings
          </button>
          <button
            type="button"
            :class="['text-danger', button({ variant: 'ghost', size: 'sm' })]"
            :aria-label="`Remove ${account.email}`"
            @click="remove(account.id, account.email)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
        <dl
          v-if="shown === account.id"
          class="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-paper px-4 py-3 text-px-13"
        >
          <dt class="text-muted">IMAP</dt>
          <dd>{{ status.imap.host }} port {{ status.imap.port }}, {{ status.imap.security }}</dd>
          <dt class="text-muted">SMTP</dt>
          <dd>{{ status.smtp.host }} port {{ status.smtp.port }}, {{ status.smtp.security }}</dd>
          <dt class="text-muted">User name</dt>
          <dd>{{ account.email }}</dd>
          <dt class="text-muted">Password</dt>
          <dd class="font-mono break-all">{{ account.password }}</dd>
        </dl>
      </li>
    </ul>
  </section>
</template>
