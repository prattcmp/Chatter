<script setup lang="ts">
/**
 * Adding a mail account: Gmail and Microsoft 365 sign in with their own
 * page (OAuth), Proton Mail signs in here a step at a time; anything else
 * is set up by hand (the form in accounts_section.vue).
 *
 * In the desktop app, "Sync through the Chatter server" decides where the
 * mailbox lives. Checked (the default), the server syncs it, so it's on
 * every device. Unchecked, it stays on this computer and the server never
 * hears of it. For now only Proton can stay on this computer (the desktop
 * app's own bridge, desktop/src/proton.ts); the others follow when the
 * desktop app syncs mail itself.
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { toast } from 'vue-sonner'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import {
  accounts,
  type MailAccount,
  type MailProvider,
  type ProtonContinue,
  type ProtonStep,
} from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { desktop } from '~/lib/desktop'
import { clientKind, openConnectPage } from '~/lib/native'
import { button, field } from '~/styles'

const emit = defineEmits<{
  /** Set up by hand instead. */
  manual: []
  /** An account was added (or is being added in another window). */
  added: [account: MailAccount | null]
  /** A mailbox was added on this computer. */
  addedHere: []
  cancel: []
}>()

const providers = computed(() => appState.mail?.providers)
/** The desktop app can keep a mailbox on this computer (older builds can't). */
const canStayLocal = Boolean(desktop?.proton)
const onServer = ref(true)
const choosing = ref<'pick' | 'proton'>('pick')
const busy = ref(false)
const error = ref('')

/** Only Proton can stay on this computer for now. */
const localReady = (provider: MailProvider) => provider === 'proton'
const unavailable = (provider: MailProvider) => !onServer.value && !localReady(provider)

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

type Step = 'credentials' | ProtonStep['step']
type Reply = Omit<ProtonStep, 'verifyUrl'> & { verifyUrl?: string | null }

/** A failed step; `startOver` when the sign-in is gone and has to begin again. */
class SignInError extends Error {
  constructor(
    message: string,
    readonly startOver: boolean
  ) {
    super(message)
  }
}

/** This computer's bridge replies with its error instead of throwing: make it throw too. */
async function onThisComputer(
  reply: Promise<Awaited<ReturnType<DesktopProtonBridge['login']>>>
): Promise<Reply> {
  const result = await reply
  if (result.error || !result.step) {
    throw new SignInError(result.error ?? 'Signing in to Proton failed.', !result.loginId)
  }
  return { loginId: result.loginId, step: result.step, verifyUrl: result.verifyUrl, account: null }
}

/** The same sign-in steps, run by the server's bridge or this computer's. */
const signIn = {
  start: (username: string, password: string): Promise<Reply> =>
    onServer.value
      ? accounts.protonLogin(username, password)
      : onThisComputer(desktop!.proton!.login(username, password)),
  next: (loginId: string, input: ProtonContinue): Promise<Reply> =>
    onServer.value
      ? accounts.protonContinue(loginId, input)
      : onThisComputer(desktop!.proton!.continue(loginId, input)),
  cancel: async (loginId: string) => {
    await (onServer.value ? accounts.protonCancel(loginId) : desktop!.proton!.cancel(loginId))
  },
}

const proton = ref({ username: '', password: '', code: '', mailboxPassword: '' })
const step = ref<Step>('credentials')
const loginId = ref<string | null>(null)
/** At 'human-verification': Proton's page for its check. */
const verifyUrl = ref<string | null>(null)

function nextInput(): ProtonContinue {
  if (step.value === 'human-verification') return { humanVerified: true }
  if (step.value === 'totp') return { totp: proton.value.code }
  return { mailboxPassword: proton.value.mailboxPassword }
}

async function protonNext() {
  busy.value = true
  error.value = ''
  const was = step.value
  try {
    const result =
      was === 'credentials'
        ? await signIn.start(proton.value.username.trim(), proton.value.password)
        : await signIn.next(loginId.value!, nextInput())
    loginId.value = result.loginId
    step.value = result.step
    verifyUrl.value = result.verifyUrl ?? null
    if (was === 'human-verification' && result.step === 'human-verification') {
      error.value = 'Proton hasn’t seen the check finished yet. Open it, finish it, then continue.'
    }
    if (result.step === 'done') {
      if (onServer.value) emit('added', result.account)
      else emit('addedHere')
    }
  } catch (err) {
    error.value = (err as Error).message
    // A failed retry after the check can't be continued (the password is gone): start again.
    if ((err instanceof SignInError && err.startOver) || was === 'human-verification') {
      if (loginId.value) await signIn.cancel(loginId.value).catch(() => undefined)
      loginId.value = null
      step.value = 'credentials'
      verifyUrl.value = null
    }
  } finally {
    // The passwords were for this sign-in only.
    proton.value.password = ''
    proton.value.mailboxPassword = ''
    proton.value.code = ''
    busy.value = false
  }
}

/**
 * Proton's check, on its own page: a new tab (web) or the browser (desktop),
 * so this sign-in stays put. On iOS it opens in the sign-in sheet; closing
 * the sheet carries on.
 */
async function openCheck() {
  if (!verifyUrl.value) return
  if (clientKind() === 'ios') {
    await openConnectPage(verifyUrl.value)
    if (step.value === 'human-verification' && !busy.value) await protonNext()
  } else {
    window.open(verifyUrl.value, '_blank', 'noopener')
  }
}

async function back() {
  if (loginId.value) await signIn.cancel(loginId.value).catch(() => undefined)
  loginId.value = null
  verifyUrl.value = null
  step.value = 'credentials'
  error.value = ''
  choosing.value = 'pick'
}

const option =
  'flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line px-4 py-3 text-left hover:bg-paper disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <div class="mt-5" data-testid="connect-account">
    <div v-if="choosing === 'pick'" class="flex flex-col gap-2">
      <div v-if="canStayLocal" class="mb-2" data-testid="sync-with-server">
        <label class="flex items-center gap-2 text-px-13.5 font-medium">
          <input v-model="onServer" type="checkbox" :class="check" /> Sync through the Chatter
          server
        </label>
        <p :class="[field.hint, 'mt-1 ml-6']">
          <template v-if="onServer">
            So it's on your phone and the web too. Unchecked, its mail and sign-in stay on this
            computer, and the server never sees them.
          </template>
          <template v-else>
            Its mail and sign-in stay on this computer, and the server never sees them. It syncs
            while Chatter is open here.
          </template>
        </p>
      </div>

      <button
        v-if="providers?.google"
        type="button"
        :class="option"
        :disabled="busy || unavailable('google')"
        data-testid="connect-google"
        @click="connect('google')"
      >
        <ProviderIcon provider="google" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Gmail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="unavailable('google')">Only through the server, for now.</template>
            <template v-else>Sign in with Google. No app password needed.</template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.microsoft"
        type="button"
        :class="option"
        :disabled="busy || unavailable('microsoft')"
        data-testid="connect-microsoft"
        @click="connect('microsoft')"
      >
        <ProviderIcon provider="microsoft" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Microsoft 365 or Outlook.com</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="unavailable('microsoft')">Only through the server, for now.</template>
            <template v-else>
              Sign in with Microsoft. Works for work accounts that don't allow passwords.
            </template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.proton || canStayLocal"
        type="button"
        :class="option"
        :disabled="busy || (onServer && !providers?.proton)"
        data-testid="connect-proton"
        @click="choosing = 'proton'"
      >
        <ProviderIcon provider="proton" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Proton Mail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="onServer">
              Through a bridge on the Chatter server, which decrypts your mail there.
            </template>
            <template v-else>
              Through a bridge in this app, which decrypts your mail on this computer.
            </template>
          </span>
        </span>
      </button>
      <button
        type="button"
        :class="option"
        :disabled="unavailable('imap')"
        data-testid="connect-manual"
        @click="emit('manual')"
      >
        <ProviderIcon provider="imap" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Another provider</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="unavailable('imap')">Only through the server, for now.</template>
            <template v-else>Its IMAP and SMTP servers and password.</template>
          </span>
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
      <p class="flex items-start gap-2 text-px-13.5 text-muted">
        <ProviderIcon provider="proton" class="mt-0.5" />
        <span v-if="onServer">
          Your Proton passwords are used once, on the Chatter server, to sign in and unlock your
          keys; they aren't kept. From then on the server can read the account's mail, as with any
          other account in the Email tab. Proton only lets some apps and plans use IMAP, so it may
          say no.
        </span>
        <span v-else>
          Your Proton passwords are used once, on this computer, to sign in and unlock your keys;
          they aren't kept. The mail is decrypted here while Chatter is running, and nothing goes
          through the Chatter server. Proton only lets some apps and plans use IMAP, so it may say
          no.
        </span>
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
      <div v-else-if="step === 'human-verification'" class="space-y-2" data-testid="proton-check">
        <p :class="field.hint">
          Proton wants to check you're human before this sign-in. Do its check on Proton's page,
          then come back here and continue.
        </p>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="busy || !verifyUrl"
          @click="openCheck"
        >
          <ExternalLink :size="15" /> Open Proton's check
        </button>
      </div>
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
