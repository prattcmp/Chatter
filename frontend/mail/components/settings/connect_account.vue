<script setup lang="ts">
/**
 * Adding a mail account: Gmail and Microsoft 365 sign in with their own
 * page (OAuth), Proton Mail signs in here through the server's bridge, a
 * step at a time; anything else is set up by hand (the form in
 * accounts_section.vue).
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { toast } from 'vue-sonner'
import { ArrowLeft, Mail } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import { accounts, type MailAccount, type ProtonStep } from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { clientKind, openConnectPage } from '~/lib/native'
import { button, field } from '~/styles'

const emit = defineEmits<{
  /** Set up by hand instead. */
  manual: []
  /** An account was added (or is being added in another window). */
  added: [account: MailAccount | null]
  cancel: []
}>()

const providers = computed(() => appState.mail?.providers)
const choosing = ref<'pick' | 'proton'>('pick')
const busy = ref(false)
const error = ref('')

/* ---------------------------- Gmail, Microsoft ---------------------------- */

const waitingFor = ref<'google' | 'microsoft' | null>(null)

/** On the desktop, the browser finishes the sign-in: look again when the app is back in front. */
function onFocus() {
  if (!waitingFor.value) return
  waitingFor.value = null
  emit('added', null)
}
window.addEventListener('focus', onFocus)
onBeforeUnmount(() => window.removeEventListener('focus', onFocus))

async function connect(provider: 'google' | 'microsoft') {
  busy.value = true
  try {
    const url = await accounts.oauthStart(provider, clientKind())
    if (clientKind() === 'desktop') waitingFor.value = provider
    await openConnectPage(url)
    if (clientKind() === 'ios') emit('added', null)
  } catch (err) {
    toast.error((err as Error).message)
  } finally {
    busy.value = false
  }
}

/* ---------------------------------- Proton -------------------------------- */

const proton = ref<{ username: string; password: string; code: string; mailboxPassword: string }>({
  username: '',
  password: '',
  code: '',
  mailboxPassword: '',
})
const step = ref<'credentials' | ProtonStep['step']>('credentials')
const loginId = ref<string | null>(null)

async function protonNext() {
  busy.value = true
  error.value = ''
  try {
    let result: ProtonStep
    if (step.value === 'credentials') {
      result = await accounts.protonLogin(proton.value.username.trim(), proton.value.password)
    } else if (step.value === 'totp') {
      result = await accounts.protonContinue(loginId.value!, { totp: proton.value.code })
    } else {
      result = await accounts.protonContinue(loginId.value!, {
        mailboxPassword: proton.value.mailboxPassword,
      })
    }
    // The passwords were for this sign-in only.
    proton.value.password = ''
    proton.value.mailboxPassword = ''
    proton.value.code = ''
    loginId.value = result.loginId
    step.value = result.step
    if (result.step === 'done') emit('added', result.account)
  } catch (err) {
    error.value = (err as Error).message
  } finally {
    busy.value = false
  }
}

async function back() {
  if (loginId.value) await accounts.protonCancel(loginId.value).catch(() => undefined)
  loginId.value = null
  step.value = 'credentials'
  error.value = ''
  choosing.value = 'pick'
}

const option =
  'flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line px-4 py-3 text-left hover:bg-paper disabled:cursor-default disabled:opacity-60'
</script>

<template>
  <div class="mt-5" data-testid="connect-account">
    <div v-if="choosing === 'pick'" class="flex flex-col gap-2">
      <button
        v-if="providers?.google"
        type="button"
        :class="option"
        :disabled="busy"
        data-testid="connect-google"
        @click="connect('google')"
      >
        <Mail :size="18" class="text-muted" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Gmail</span>
          <span class="block text-px-12.5 text-muted"
            >Sign in with Google. No app password needed.</span
          >
        </span>
      </button>
      <button
        v-if="providers?.microsoft"
        type="button"
        :class="option"
        :disabled="busy"
        data-testid="connect-microsoft"
        @click="connect('microsoft')"
      >
        <Mail :size="18" class="text-muted" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Microsoft 365 or Outlook.com</span>
          <span class="block text-px-12.5 text-muted">
            Sign in with Microsoft. Works for work accounts that don't allow passwords.
          </span>
        </span>
      </button>
      <button
        v-if="providers?.proton"
        type="button"
        :class="option"
        :disabled="busy"
        data-testid="connect-proton"
        @click="choosing = 'proton'"
      >
        <Mail :size="18" class="text-muted" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Proton Mail</span>
          <span class="block text-px-12.5 text-muted">
            Through a bridge on this Chatter server, which decrypts your mail here.
          </span>
        </span>
      </button>
      <button type="button" :class="option" data-testid="connect-manual" @click="emit('manual')">
        <Mail :size="18" class="text-muted" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Another provider</span>
          <span class="block text-px-12.5 text-muted">Its IMAP and SMTP servers and password.</span>
        </span>
      </button>
      <p v-if="waitingFor" class="text-px-13 text-muted">
        Finish signing in in your browser, then come back here.
      </p>
      <div class="mt-2">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          @click="emit('cancel')"
        >
          Cancel
        </button>
      </div>
    </div>

    <form
      v-else
      class="flex flex-col gap-4"
      data-testid="proton-login"
      @submit.prevent="protonNext"
    >
      <p class="text-px-13.5 text-muted">
        Your Proton passwords are used once, here on this server, to sign in and unlock your keys;
        they aren't kept. From then on this server can read the account's mail, as with any other
        account in the Email tab. Proton only lets some apps and plans use IMAP, so it may say no.
      </p>
      <template v-if="step === 'credentials'">
        <TextField
          v-model="proton.username"
          label="Proton address or username"
          name="protonUsername"
          autocomplete="username"
          required
        />
        <TextField
          v-model="proton.password"
          label="Password"
          name="protonPassword"
          type="password"
          autocomplete="current-password"
          required
        />
      </template>
      <TextField
        v-else-if="step === 'totp'"
        v-model="proton.code"
        label="Code from your authenticator app"
        name="protonCode"
        autocomplete="one-time-code"
        required
      />
      <TextField
        v-else-if="step === 'mailbox-password'"
        v-model="proton.mailboxPassword"
        label="Mailbox password"
        name="protonMailboxPassword"
        type="password"
        autocomplete="off"
        hint="Your account uses a second password for its mail."
        required
      />
      <p v-if="error" :class="[field.hint, 'text-danger']" role="alert" data-testid="proton-error">
        {{ error }}
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">
          {{ busy ? 'Signing in…' : step === 'credentials' ? 'Sign in' : 'Continue' }}
        </button>
        <button type="button" :class="button({ variant: 'secondary', size: 'sm' })" @click="back">
          <ArrowLeft :size="15" /> Back
        </button>
      </div>
    </form>
  </div>
</template>
