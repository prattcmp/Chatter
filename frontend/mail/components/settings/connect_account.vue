<script setup lang="ts">
/**
 * Adding a mail account: Gmail and Microsoft 365 sign in with their own
 * page (OAuth), Proton Mail signs in here a step at a time; anything else
 * is set up by hand (the form in accounts_section.vue).
 *
 * In the desktop app, "Store encrypted on the Chatter server" decides where
 * the mailbox lives. Checked (the default), the server syncs it, so it's on
 * every device, and keeps its mail so that only those can open it
 * (lib/sealed.ts), which is turned on first if it isn't yet. (With sign-in
 * off there are no keys: the box then only says that it syncs.) Unchecked, it's kept on this computer by the app's mail
 * engine (lib/local_engine.ts), and the server never hears of it. Gmail
 * and Microsoft can stay here when the engine has their sign-in apps.
 *
 * In an app that can fetch mail itself (lib/device_mail.ts), the choice is
 * whether it does: then the server gets neither the sign-in nor any mail it
 * could read.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { toast } from 'vue-sonner'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import EncryptFirst from '~/mail/components/settings/encrypt_first.vue'
import {
  accounts,
  type AccountHome,
  type MailAccount,
  type MailProvider,
  type ProtonContinue,
  type ProtonStep,
} from '~/mail/lib/mail'
import { appState, type MailProviders } from '~/mail/lib/app_state'
import { encryption } from '~/mail/lib/encryption_state'
import { deviceProviders, fetchesMail } from '~/mail/lib/device_mail'
import { localMailOffered, startLocalMail } from '~/mail/lib/local_engine'
import { device } from '~/mail/lib/platform'
import { clientKind, openConnectPage } from '~/lib/native'
import { button, field } from '~/styles'

const emit = defineEmits<{
  /** Set up by hand instead, there. */
  manual: [home: AccountHome]
  /** An account was added (or is being added in another window). */
  added: [account: MailAccount | null]
  cancel: []
}>()

const providers = computed(() => appState.mail?.providers)
const canStayLocal = localMailOffered
const onServer = ref(true)
/** This device signs in to the mailbox and fetches it, not the server. */
const onDevice = ref(fetchesMail && encryption.available)
const home = computed<AccountHome>(() =>
  !onServer.value ? 'local' : onDevice.value ? 'device' : 'server'
)
const choosing = ref<'pick' | 'proton'>('pick')
const busy = ref(false)
const error = ref('')

/* -------------------------------- Encryption ------------------------------- */

/** What was chosen, waiting for encryption to be on: nothing is stored before it is. */
const next = ref<(() => void) | null>(null)

function encryptedFirst(go: () => void) {
  if (!onServer.value || !encryption.available || encryption.keyId) return go()
  next.value = go
}

function encrypted() {
  const go = next.value
  next.value = null
  go?.()
}

/* ------------------------------ This computer ----------------------------- */

/** What this computer's engine can add, once it's started (unchecking the box starts it). */
const localProviders = ref<MailProviders | null>(null)
const localStarting = ref(false)
const localProblem = ref('')

watch(onServer, async (server) => {
  if (server || localProviders.value) return
  localStarting.value = true
  localProblem.value = ''
  try {
    await startLocalMail()
    localProviders.value = await accounts.localProviders()
  } catch (err) {
    localProblem.value = (err as Error).message
  } finally {
    localStarting.value = false
  }
})

/** Whether a provider can't be chosen where the box says. */
function unavailable(provider: MailProvider) {
  if (home.value === 'device') {
    if (provider === 'proton') return true
    return provider !== 'imap' && !deviceProviders.value.includes(provider)
  }
  if (onServer.value) {
    return provider !== 'imap' && !providers.value?.[provider]
  }
  if (localStarting.value || localProblem.value || !localProviders.value) return true
  return provider !== 'imap' && !localProviders.value[provider]
}

/* ---------------------------- Gmail, Microsoft ---------------------------- */

/** Waiting for the browser (desktop) to finish signing in. */
const waitingFor = ref<'google' | 'microsoft' | null>(null)

/** Kept on this computer, the browser finishes it there: look again when the app is back in front. */
function onFocus() {
  if (!waitingFor.value || home.value !== 'local') return
  waitingFor.value = null
  emit('added', null)
}
window.addEventListener('focus', onFocus)
onBeforeUnmount(() => window.removeEventListener('focus', onFocus))

/** Straight to Google's or Microsoft's sign-in (accounts.connect). */
async function connect(provider: 'google' | 'microsoft') {
  busy.value = true
  if (clientKind() === 'desktop' && home.value !== 'device') waitingFor.value = provider
  try {
    if (home.value === 'device') {
      const account = await accounts.addHere({ provider })
      if (account) emit('added', account)
      return
    }
    const result = await accounts.connect(provider, home.value)
    if (result === 'opened') {
      // The website has left for the provider; iOS's sheet has closed; the desktop waits for focus.
      if (clientKind() === 'ios') emit('added', null)
      return
    }
    waitingFor.value = null
    if (result) emit('added', result)
  } catch (err) {
    waitingFor.value = null
    toast.error((err as Error).message)
  } finally {
    busy.value = false
  }
}

/* ---------------------------------- Proton -------------------------------- */

type Step = 'credentials' | ProtonStep['step']

const proton = ref({ username: '', password: '', code: '', mailboxPassword: '' })
const step = ref<Step>('credentials')
const loginId = ref<string | null>(null)
/** Where this sign-in runs: fixed once it starts, whatever the box says after. */
const signingInAt = ref<AccountHome>('server')
/** At 'human-verification': Proton's page for its check. */
const verifyUrl = ref<string | null>(null)

function nextInput(): ProtonContinue {
  if (step.value === 'human-verification') return { humanVerified: true }
  if (step.value === 'totp') return { totp: proton.value.code }
  return { mailboxPassword: proton.value.mailboxPassword }
}

function chooseProton() {
  signingInAt.value = home.value
  choosing.value = 'proton'
}

async function protonNext() {
  busy.value = true
  error.value = ''
  const was = step.value
  try {
    const result =
      was === 'credentials'
        ? await accounts.protonLogin(
            proton.value.username.trim(),
            proton.value.password,
            signingInAt.value
          )
        : await accounts.protonContinue(loginId.value!, nextInput(), signingInAt.value)
    loginId.value = result.loginId
    step.value = result.step
    verifyUrl.value = result.verifyUrl ?? null
    if (was === 'human-verification' && result.step === 'human-verification') {
      error.value = 'Proton hasn’t seen the check finished yet. Open it, finish it, then continue.'
    }
    if (result.step === 'done') emit('added', result.account)
  } catch (err) {
    error.value = (err as Error).message
    // A failed retry after the check can't be continued (the password is gone): start again.
    if (was === 'human-verification') await startOver()
  } finally {
    // The passwords were for this sign-in only.
    proton.value.password = ''
    proton.value.mailboxPassword = ''
    proton.value.code = ''
    busy.value = false
  }
}

async function startOver() {
  if (loginId.value) {
    await accounts.protonCancel(loginId.value, signingInAt.value).catch(() => undefined)
  }
  loginId.value = null
  step.value = 'credentials'
  verifyUrl.value = null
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
  await startOver()
  error.value = ''
  choosing.value = 'pick'
}

const option =
  'flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line px-4 py-3 text-left hover:bg-paper disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent'
const check = 'size-4 accent-[var(--btn)]'
</script>

<template>
  <div class="mt-5" data-testid="connect-account">
    <EncryptFirst v-if="next" @done="encrypted" @cancel="next = null" />
    <div v-else-if="choosing === 'pick'" class="flex flex-col gap-2">
      <div v-if="canStayLocal" class="mb-2" data-testid="sync-with-server">
        <label class="flex items-center gap-2 text-px-13.5 font-medium">
          <input v-model="onServer" type="checkbox" :class="check" />
          {{
            encryption.available
              ? 'Store encrypted on the Chatter server'
              : 'Sync through the Chatter server'
          }}
        </label>
        <p :class="[field.hint, 'mt-1 ml-6']">
          <template v-if="onServer && encryption.available">
            So it's on your phone and the web too. Only your devices can open what's stored. The
            server sees each message as it arrives or is sent, and keeps this mailbox's sign-in.
            Unchecked, its mail and sign-in stay on this computer, and the server never sees them.
          </template>
          <template v-else-if="onServer">
            So it's on your phone and the web too. Unchecked, its mail and sign-in stay on this
            computer, and the server never sees them.
          </template>
          <template v-else-if="localStarting">Getting this computer ready…</template>
          <span v-else-if="localProblem" class="text-danger">{{ localProblem }}</span>
          <template v-else>
            Its mail and sign-in stay on this computer, and the server never sees them. It syncs
            while Chatter is open here, and isn't on your phone or the web.
          </template>
        </p>
      </div>
      <div v-else-if="fetchesMail && encryption.available" class="mb-2" data-testid="fetch-here">
        <label class="flex items-center gap-2 text-px-13.5 font-medium">
          <input v-model="onDevice" type="checkbox" :class="check" />
          Fetch and send from my own devices
        </label>
        <p :class="[field.hint, 'mt-1 ml-6']">
          <template v-if="onDevice">
            This {{ device }} signs in to the mailbox itself. The Chatter server never gets the
            sign-in, and stores only encrypted copies it can't read. New mail comes in while Chatter
            is open, and now and then while it's closed. Mail can't be scheduled for later. Sign in
            on each device you want to send from.
          </template>
          <template v-else>
            The Chatter server signs in to the mailbox, so new mail comes in at any time. It sees
            each message as it arrives or is sent, and keeps the sign-in. What it stores is
            encrypted, and only your devices can open it.
          </template>
        </p>
      </div>
      <p
        v-else-if="encryption.available"
        :class="[field.hint, 'mb-2']"
        data-testid="stored-encrypted"
      >
        Its mail is stored encrypted on the Chatter server, and only your devices can open it. The
        server sees each message as it arrives or is sent, and keeps this mailbox's sign-in.
      </p>

      <button
        v-if="providers?.google || localProviders?.google || deviceProviders.includes('google')"
        type="button"
        :class="option"
        :disabled="busy || unavailable('google')"
        data-testid="connect-google"
        @click="encryptedFirst(() => connect('google'))"
      >
        <ProviderIcon provider="google" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Gmail</span>
          <span class="block text-px-12.5 text-muted">
            <template
              v-if="
                home === 'device'
                  ? unavailable('google')
                  : !onServer && localProviders && !localProviders.google
              "
            >
              Only through the server: this app has no Google sign-in of its own yet.
            </template>
            <template v-else>Sign in with Google. No app password needed.</template>
          </span>
        </span>
      </button>
      <button
        v-if="
          providers?.microsoft || localProviders?.microsoft || deviceProviders.includes('microsoft')
        "
        type="button"
        :class="option"
        :disabled="busy || unavailable('microsoft')"
        data-testid="connect-microsoft"
        @click="encryptedFirst(() => connect('microsoft'))"
      >
        <ProviderIcon provider="microsoft" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Microsoft 365 or Outlook.com</span>
          <span class="block text-px-12.5 text-muted">
            <template
              v-if="
                home === 'device'
                  ? unavailable('microsoft')
                  : !onServer && localProviders && !localProviders.microsoft
              "
            >
              Only through the server: this app has no Microsoft sign-in of its own yet.
            </template>
            <template v-else>
              Sign in with Microsoft. Works for work accounts that don't allow passwords.
            </template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.proton || localProviders?.proton"
        type="button"
        :class="option"
        :disabled="busy || unavailable('proton')"
        data-testid="connect-proton"
        @click="encryptedFirst(chooseProton)"
      >
        <ProviderIcon provider="proton" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Proton Mail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="home === 'device'">
              Only through the server, by a bridge that decrypts your mail there.
            </template>
            <template v-else-if="onServer">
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
        @click="encryptedFirst(() => emit('manual', home))"
      >
        <ProviderIcon provider="imap" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Another provider</span>
          <span class="block text-px-12.5 text-muted">
            Its IMAP and SMTP servers and password.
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
        <span v-if="signingInAt === 'server'">
          Your Proton passwords are used once, on the Chatter server, to sign in and unlock your
          keys; they aren't kept. From then on the server can fetch and decrypt the account's mail,
          as with any other account in the Email tab. Proton only lets some apps and plans use IMAP,
          so it may say no.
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
