<script setup lang="ts">
/**
 * Adding a mail account: Gmail and Microsoft 365 sign in with their own
 * page (OAuth), and so does Yahoo where the server's app may, else with an
 * app password (yahoo_sign_in.vue). Proton Mail signs in here a step at a
 * time; anything else is set up by hand (the form in accounts_section.vue).
 *
 * First the choice of how it works (mailbox_mode.vue): Private, unless the
 * person says otherwise, where this device signs in to the mailbox itself
 * (lib/device_mail.ts); or Always on, where the server does. The person's
 * keys are unlocked first, and what the server stores is encrypted. With sign-in off on the server there are
 * no keys, and only the server can fetch.
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import MailboxMode from '~/mail/components/settings/mailbox_mode.vue'
import EncryptFirst from '~/mail/components/settings/encrypt_first.vue'
import YahooSignIn from '~/mail/components/settings/yahoo_sign_in.vue'
import {
  PROVIDER_LABELS,
  accounts,
  type AccountHome,
  type MailAccount,
  type MailProvider,
  type OAuthProvider,
  type ProtonContinue,
  type ProtonStep,
} from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { encryption } from '~/mail/lib/encryption_state'
import { canSignInHere, deviceProviders, fetchesMail, takesPasswords } from '~/mail/lib/device_mail'
import type { MailboxMode as Mode } from '~/mail/lib/mailbox_modes'
import { clientKind, openConnectPage } from '~/lib/native'
import { useE2ee } from '~/composables/use_e2ee'
import { button, field } from '~/styles'
// For libcurl.js, which reaches other providers from the website.
import notice from '~/mail/lib/tunnel/NOTICE.txt?url'

const emit = defineEmits<{
  /** Set up by hand instead, there. */
  manual: [home: AccountHome]
  /** An account was added (or is being added in another window). A Private one is only a number. */
  added: [account: MailAccount | number | null]
  cancel: []
}>()

const providers = computed(() => appState.mail?.providers)
const picked = ref<Mode>('private')
/** Private until the person picks the other. With sign-in off, only the server could: it says so. */
const mode = computed<Mode>({
  get: () => (encryption.available ? picked.value : 'always-on'),
  set: (now) => (picked.value = now),
})
const home = computed<AccountHome>(() => (mode.value === 'private' ? 'device' : 'server'))
const choosing = ref<'pick' | 'proton' | 'yahoo'>('pick')
const busy = ref(false)
const error = ref('')

/* -------------------------------- Encryption ------------------------------- */

const { status: keysStatus } = useE2ee()
/** What was chosen, waiting for the keys, and for the server to encrypt what it stores. */
const next = ref<(() => void) | null>(null)

function encryptedFirst(go: () => void) {
  const ready = home.value === 'device' ? keysStatus.value === 'ready' : encryption.keyId
  if (!encryption.available || ready) return go()
  next.value = go
}

function encrypted() {
  const go = next.value
  next.value = null
  go?.()
}

/** Whether a provider can't be chosen where the box says. */
function unavailable(provider: MailProvider) {
  if (home.value === 'server') return provider !== 'imap' && !providers.value?.[provider]
  return !canSignInHere(provider)
}

/** Why, in a line. */
const why = (provider: MailProvider) =>
  fetchesMail
    ? `Private isn't set up for ${PROVIDER_LABELS[provider]} in this app yet.`
    : 'Private: add it in the iPhone or computer app, then it shows here too.'

/* ------------------------- Gmail, Microsoft, Yahoo ------------------------ */

/** Waiting for the browser (desktop) to finish signing in. */
const waitingFor = ref<OAuthProvider | null>(null)

/** How Yahoo is signed in to: on its own page where the server's app may, else with an app password. */
const yahooWay = computed(() => (home.value === 'server' ? providers.value?.yahoo : 'app-password'))

function chooseYahoo() {
  if (yahooWay.value === 'oauth') return void connect('yahoo')
  signingInAt.value = home.value
  choosing.value = 'yahoo'
}

/** Straight to the provider's own sign-in (accounts.connect). */
async function connect(provider: OAuthProvider) {
  busy.value = true
  if (clientKind() === 'desktop') waitingFor.value = provider
  try {
    // Not Yahoo: chooseYahoo.
    if (home.value === 'device' && provider !== 'yahoo') {
      const id = await accounts.addHere({ provider })
      waitingFor.value = null
      if (id !== null) emit('added', id)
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
</script>

<template>
  <div class="mt-5" data-testid="connect-account">
    <EncryptFirst
      v-if="next"
      :keys-only="home === 'device'"
      @done="encrypted"
      @cancel="next = null"
    />
    <!-- Not before the server has said what it can do: nothing is Always on by default. -->
    <p v-else-if="!appState.mail" class="text-px-13.5 text-muted" data-testid="connect-loading">
      Loading…
    </p>
    <div v-else-if="choosing === 'pick'" class="flex flex-col gap-2">
      <MailboxMode v-if="encryption.available" v-model="mode" class="mb-2" />
      <p
        v-if="!encryption.available"
        class="mb-2 rounded-lg bg-paper px-4 py-3 text-px-13"
        data-testid="only-always-on"
      >
        Sign-in is off on this Chatter server, so your devices have no keys to encrypt with.
        Mailboxes here are Always on: the server signs in to them and can read their mail.
      </p>
      <p
        v-if="mode === 'private' && !fetchesMail"
        class="mb-2 rounded-lg bg-paper px-4 py-3 text-px-13"
        data-testid="private-needs-app"
      >
        <template v-if="takesPasswords">
          This website can fetch it and send from it while it's open. The password stays encrypted
          in this browser.
          <template v-if="deviceProviders.length">
            Gmail and Microsoft 365 ask you to sign in again about every hour.
          </template>
          To go on without the website, sign in on your phone or computer too.
          <a :href="notice" target="_blank" rel="noopener" class="underline">Licences</a>
        </template>
        <template v-else-if="deviceProviders.length">
          This website can fetch it and send from it while it's open, about an hour for each
          sign-in. Sign in on your phone or computer too, and it goes on without the website. Any
          other provider has to be added there.
        </template>
        <template v-else>
          The website can't sign in to a mailbox itself. Add this one in Chatter's iPhone or
          computer app, and its mail shows here too. Or choose Always on.
        </template>
      </p>

      <button
        v-if="providers?.google || deviceProviders.includes('google')"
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
            <template v-if="home === 'device' && unavailable('google')">{{
              why('google')
            }}</template>
            <template v-else>Sign in with Google. No app password needed.</template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.microsoft || deviceProviders.includes('microsoft')"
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
            <template v-if="home === 'device' && unavailable('microsoft')">{{
              why('microsoft')
            }}</template>
            <template v-else>
              Sign in with Microsoft. Works for work accounts that don't allow passwords.
            </template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.yahoo"
        type="button"
        :class="option"
        :disabled="busy || unavailable('yahoo')"
        data-testid="connect-yahoo"
        @click="encryptedFirst(chooseYahoo)"
      >
        <ProviderIcon provider="yahoo" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Yahoo Mail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="home === 'device' && unavailable('yahoo')">{{ why('yahoo') }}</template>
            <template v-else-if="yahooWay === 'oauth'">
              Sign in with Yahoo. No app password needed.
            </template>
            <template v-else>With an app password you make at Yahoo.</template>
          </span>
        </span>
      </button>
      <button
        v-if="providers?.proton"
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
              Always on only: Proton needs a bridge, which decrypts your mail on the server.
            </template>
            <template v-else>
              Through a bridge on the Chatter server, which decrypts your mail there.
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

    <YahooSignIn
      v-else-if="choosing === 'yahoo'"
      :home="signingInAt"
      @signed-in="emit('added', $event)"
      @back="choosing = 'pick'"
    />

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
