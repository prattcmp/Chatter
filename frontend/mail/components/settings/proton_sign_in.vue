<script setup lang="ts">
/**
 * Signing in to a Proton Mail account, a step at a time: its password, then
 * whatever Proton asks for next (its human check, a code, a second password).
 * What's typed goes to Proton Mail Bridge on the Chatter server, once
 * (services/mail/proton_mail/ there), whichever app this is.
 */
import { onBeforeUnmount, ref } from 'vue'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import { ApiError } from '~/mail/lib/http'
import { accounts, type MailAccount, type ProtonContinue, type ProtonStep } from '~/mail/lib/mail'
import { clientKind, openConnectPage } from '~/lib/native'
import { button, field } from '~/styles'

const props = defineProps<{
  /** Signing in again to this one, which is here already. */
  account?: MailAccount
}>()
const emit = defineEmits<{ done: [account: MailAccount]; back: [] }>()

type Step = 'credentials' | ProtonStep['step']

const username = ref(props.account?.emailAddress ?? '')
const password = ref('')
const code = ref('')
const mailboxPassword = ref('')
const step = ref<Step>('credentials')
const loginId = ref<string | null>(null)
/** At 'human-verification': Proton's page for its check. */
const verifyUrl = ref<string | null>(null)
const busy = ref(false)
const error = ref('')
let gone = false

function nextInput(): ProtonContinue {
  if (step.value === 'human-verification') return { humanVerified: true }
  if (step.value === 'totp') return { totp: code.value }
  return { mailboxPassword: mailboxPassword.value }
}

async function next() {
  busy.value = true
  error.value = ''
  const was = step.value
  try {
    const result =
      was === 'credentials'
        ? await accounts.protonSignIn(username.value.trim(), password.value, Boolean(props.account))
        : await accounts.protonContinue(loginId.value!, nextInput())
    loginId.value = result.loginId
    // Left meanwhile: the server needn't wait for the next step.
    if (gone) return cancel()
    step.value = result.step
    verifyUrl.value = result.verifyUrl
    if (was === 'human-verification' && result.step === 'human-verification') {
      error.value = 'Proton hasn’t seen the check finished yet. Open it, finish it, then continue.'
    }
    if (result.step === 'done' && result.account) emit('done', result.account)
  } catch (err) {
    error.value = (err as Error).message
    // Some can be tried again right there. Otherwise it starts over.
    if (!(err instanceof ApiError && err.body?.over === false)) restart()
  } finally {
    // Each is for this one step only.
    password.value = ''
    mailboxPassword.value = ''
    code.value = ''
    busy.value = false
  }
}

function restart() {
  loginId.value = null
  step.value = 'credentials'
  verifyUrl.value = null
}

/** The server holds the turn for this sign-in: others wait for it. */
function cancel() {
  const id = loginId.value
  restart()
  if (id) void accounts.protonCancel(id).catch(() => undefined)
}

onBeforeUnmount(() => {
  gone = true
  cancel()
})

/**
 * Proton's check, on its own page: a new tab (web) or the browser (desktop),
 * so this sign-in stays put. On iOS it opens in the sign-in sheet; closing
 * the sheet carries on.
 */
async function openCheck() {
  if (!verifyUrl.value) return
  if (clientKind() === 'ios') {
    await openConnectPage(verifyUrl.value)
    if (step.value === 'human-verification' && !busy.value) await next()
  } else {
    window.open(verifyUrl.value, '_blank', 'noopener')
  }
}
</script>

<template>
  <form class="flex flex-col gap-4" data-testid="proton-sign-in" @submit.prevent="next">
    <div
      class="flex items-start gap-3 rounded-lg bg-paper px-4 py-3 text-px-13"
      data-testid="proton-notice"
    >
      <ProviderIcon provider="proton" class="mt-0.5 shrink-0" />
      <div class="space-y-2">
        <p class="font-medium">Proton Mail is Always on only</p>
        <p>
          The Chatter server runs Proton Mail Bridge, Proton's own app, and signs in to your account
          through it. It keeps a copy of the mailbox and can read this mail, which Proton itself
          can't.
        </p>
        <p>
          Your Proton password and code go to Bridge on that server, once, and aren't saved. The
          sign-in stays there until you remove the account here.
        </p>
        <p>
          You need a paid Proton Mail plan. Proton's terms limit who you may give your sign-in to,
          and it can restrict an account it thinks breaks them, so only go on if you trust whoever
          runs this server.
        </p>
      </div>
    </div>
    <template v-if="step === 'credentials'">
      <TextField
        v-model="username"
        label="Proton address or user name"
        name="protonUsername"
        autocomplete="off"
        required
      />
      <TextField
        v-model="password"
        label="Proton password"
        name="protonPassword"
        type="password"
        autocomplete="off"
        required
      />
    </template>
    <div v-else-if="step === 'human-verification'" class="space-y-2" data-testid="proton-check">
      <p :class="field.hint">
        Proton wants to check you're human before this sign-in. Do its check on Proton's page, then
        come back here and continue.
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
      v-model="code"
      label="Code from your authenticator app"
      name="protonCode"
      autocomplete="one-time-code"
      required
    />
    <TextField
      v-else-if="step === 'mailbox-password'"
      v-model="mailboxPassword"
      label="Mailbox password"
      name="protonMailboxPassword"
      type="password"
      autocomplete="off"
      hint="Your account uses a second password for its mail."
      required
    />
    <p v-if="error" :class="field.error" role="alert" data-testid="proton-error">
      {{ error }}
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">
        {{ busy ? 'Signing in…' : step === 'credentials' ? 'Sign in' : 'Continue' }}
      </button>
      <button
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        @click="emit('back')"
      >
        <ArrowLeft :size="15" /> Back
      </button>
    </div>
  </form>
</template>
