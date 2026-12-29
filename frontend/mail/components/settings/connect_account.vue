<script setup lang="ts">
/**
 * Adding a mail account: Gmail and Microsoft 365 sign in with their own
 * page (OAuth), and so does Yahoo where the server's app may, else with an
 * app password (yahoo_sign_in.vue). Gmail takes an app password too
 * (gmail_sign_in.vue) where Google's page isn't set up or didn't work. Proton Mail goes through the server's
 * Bridge (proton_sign_in.vue), Always on only; anything else is set up by hand
 * (the form in accounts_section.vue).
 *
 * First the choice of how it works (mailbox_mode.vue): Private, unless the
 * person says otherwise, where this device signs in to the mailbox itself
 * (lib/device_mail.ts); or Always on, where the server does. The person's
 * keys are unlocked first, and what the server stores is encrypted. With sign-in off on the server there are
 * no keys, and only the server can fetch.
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import MailboxMode from '~/mail/components/settings/mailbox_mode.vue'
import ProtonSignIn from '~/mail/components/settings/proton_sign_in.vue'
import EncryptFirst from '~/mail/components/settings/encrypt_first.vue'
import YahooSignIn from '~/mail/components/settings/yahoo_sign_in.vue'
import GmailSignIn from '~/mail/components/settings/gmail_sign_in.vue'
import { ApiError } from '~/mail/lib/http'
import {
  PROVIDER_LABELS,
  accounts,
  type AccountHome,
  type MailAccount,
  type MailProvider,
  type OAuthProvider,
} from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { encryption } from '~/mail/lib/encryption_state'
import { canSignInHere, deviceProviders, fetchesMail, takesPasswords } from '~/mail/lib/device_mail'
import type { MailboxMode as Mode } from '~/mail/lib/mailbox_modes'
import { clientKind } from '~/lib/native'
import { useE2ee } from '~/composables/use_e2ee'
import { button } from '~/styles'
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
const props = withDefaults(
  defineProps<{
    /** Straight to Gmail's app password form (back from Google's sign-in failing on the website). */
    startWithGmail?: boolean
    /** Whether there's a list to go back to (with no mailboxes yet, this is the page). */
    cancellable?: boolean
  }>(),
  { cancellable: true }
)
const choosing = ref<'pick' | 'proton' | 'yahoo' | 'gmail'>(props.startWithGmail ? 'gmail' : 'pick')
/** Where a Yahoo or Gmail app password sign-in goes: fixed once it starts, whatever the box says after. */
const signingInAt = ref<AccountHome>('server')
const busy = ref(false)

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
  if (provider === 'proton') return home.value !== 'server' || !providers.value?.protonMail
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

/** Whether Gmail can be added with an app password where the box says (not on older servers). */
const gmailByPassword = computed(() =>
  home.value === 'server' ? Boolean(providers.value?.gmail) : canSignInHere('imap')
)
/** How Gmail is signed in to: on Google's page where that's set up, else with an app password. */
const gmailWay = computed<'oauth' | 'app-password' | null>(() => {
  const google = home.value === 'server' ? providers.value?.google : canSignInHere('google')
  if (google) return 'oauth'
  return gmailByPassword.value ? 'app-password' : null
})
/** Why Google's own sign-in didn't work, shown above the app password form. */
const gmailReason = ref<string | null>(null)

function gmailAppPassword(reason: string | null = null) {
  gmailReason.value = reason
  signingInAt.value = home.value
  choosing.value = 'gmail'
}

function chooseGmail() {
  if (gmailWay.value === 'oauth') return void connect('google')
  gmailAppPassword()
}

/** Google's sign-in went wrong (not a choice still to make, which the server asks for with 409). */
const googleFailed = (err: unknown) => !(err instanceof ApiError) || err.status === 404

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
    // Gmail has another way in: its app password form, saying why.
    if (provider === 'google' && gmailByPassword.value && googleFailed(err)) {
      return gmailAppPassword((err as Error).message)
    }
    toast.error((err as Error).message)
  } finally {
    busy.value = false
  }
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
        v-if="providers?.google || providers?.gmail || deviceProviders.includes('google')"
        type="button"
        :class="option"
        :disabled="busy || !gmailWay"
        data-testid="connect-google"
        @click="encryptedFirst(chooseGmail)"
      >
        <ProviderIcon provider="google" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Gmail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="home === 'device' && !gmailWay">{{ why('google') }}</template>
            <template v-else-if="gmailWay === 'oauth'">
              Sign in with Google. No app password needed.
            </template>
            <template v-else>With an app password you make at Google.</template>
          </span>
        </span>
      </button>
      <button
        v-if="gmailWay === 'oauth' && gmailByPassword"
        type="button"
        class="-mt-1 self-start px-1 text-px-12.5 text-muted underline hover:text-ink disabled:opacity-50"
        :disabled="busy"
        data-testid="gmail-app-password"
        @click="encryptedFirst(() => gmailAppPassword())"
      >
        Google sign-in not working? Use a Gmail app password instead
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
        v-if="providers?.protonMail"
        type="button"
        :class="option"
        :disabled="busy || unavailable('proton')"
        data-testid="connect-proton"
        @click="encryptedFirst(() => (choosing = 'proton'))"
      >
        <ProviderIcon provider="proton" />
        <span class="flex-1">
          <span class="block text-sm font-medium">Proton Mail</span>
          <span class="block text-px-12.5 text-muted">
            <template v-if="home === 'device'">
              Can't be Private. Choose Always on above to add it.
            </template>
            <template v-else>
              Always on only, through Proton Mail Bridge on the Chatter server. Needs a paid plan.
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
      <div v-if="props.cancellable" class="mt-2">
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          data-testid="connect-cancel"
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

    <GmailSignIn
      v-else-if="choosing === 'gmail'"
      :home="signingInAt"
      :reason="gmailReason"
      @signed-in="emit('added', $event)"
      @back="choosing = 'pick'"
    />

    <ProtonSignIn v-else @done="emit('added', $event)" @back="choosing = 'pick'" />
  </div>
</template>
