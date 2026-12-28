<script setup lang="ts">
/**
 * Connecting Gmail with an app password: a password Google makes for one
 * app, once 2-Step Verification is on. For when signing in with Google
 * doesn't work: this server has no Google app, Google or an organization
 * blocked it, or it signed Chatter out (`again`). The mailbox is then a
 * plain IMAP one at Gmail's servers (shared/mail/gmail.ts).
 */
import { ref } from 'vue'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import { ApiError } from '~/mail/lib/http'
import { accounts, type AccountHome, type MailAccount } from '~/mail/lib/mail'
import { device } from '~/mail/lib/platform'
import { APP_PASSWORDS_HELP, APP_PASSWORDS_PAGE } from '@shared/mail/gmail'
import { button, field } from '~/styles'

const props = defineProps<{
  home: AccountHome
  /** Signing in again, to this one. */
  again?: MailAccount | null
  /** Why it's here instead of Google's own sign-in, when that went wrong. */
  reason?: string | null
}>()
/** A Private one is only a number. */
const emit = defineEmits<{ signedIn: [account: MailAccount | number]; back: [] }>()

const emailAddress = ref(props.again?.emailAddress ?? '')
const password = ref('')
const busy = ref(false)
const error = ref('')

async function signIn() {
  busy.value = true
  error.value = ''
  try {
    const address = emailAddress.value.trim()
    const account = await accounts.gmailSignIn(address, password.value, props.home, props.again)
    if (account !== null) emit('signedIn', account)
  } catch (err) {
    error.value =
      err instanceof ApiError && err.fields.emailAddress
        ? 'That isn’t a full email address, like ada@gmail.com.'
        : (err as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-4" data-testid="gmail-sign-in" @submit.prevent="signIn">
    <p
      v-if="reason"
      class="rounded-lg bg-paper px-4 py-3 text-px-13"
      role="status"
      data-testid="gmail-reason"
    >
      Google didn’t let Chatter sign in: {{ reason }}
    </p>
    <div class="flex items-start gap-2 text-px-13.5 text-muted">
      <ProviderIcon provider="google" class="mt-0.5" />
      <div>
        <p>
          Gmail also lets Chatter in with an app password: one Google makes just for Chatter, which
          you can delete there at any time. Your usual Google password won't work here.
        </p>
        <ol class="mt-2 list-decimal space-y-1 pl-5">
          <li>Turn on 2-Step Verification for your Google Account, if it isn't on yet.</li>
          <li>
            Open
            <a
              :href="APP_PASSWORDS_PAGE"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-ink underline"
              >Google's App passwords page <ExternalLink :size="13" aria-hidden="true"
            /></a>
            and sign in.
          </li>
          <li>Name it Chatter, choose Create, copy the 16 letters, and paste them below.</li>
        </ol>
      </div>
    </div>
    <TextField
      v-model="emailAddress"
      label="Gmail address"
      name="gmailAddress"
      type="email"
      autocomplete="email"
      placeholder="you@gmail.com"
      required
    />
    <TextField
      v-model="password"
      label="App password"
      name="gmailAppPassword"
      type="password"
      autocomplete="off"
      required
    />
    <p v-if="error" :class="field.error" role="alert" data-testid="gmail-error">
      {{ error }}
    </p>
    <p :class="field.hint">
      {{
        home === 'server'
          ? 'It’s kept encrypted on the Chatter server, which fetches and sends your mail.'
          : `It’s kept encrypted on this ${device}, and the Chatter server never sees it.${home === 'device' ? ' Your other devices each ask for one too: the same one works.' : ''}`
      }}
      No App passwords page?
      <a :href="APP_PASSWORDS_HELP" target="_blank" rel="noopener noreferrer" class="underline"
        >Work, school and Advanced Protection accounts often don't have one</a
      >.
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">
        {{ busy ? 'Checking with Google…' : 'Connect' }}
      </button>
      <button
        type="button"
        :class="button({ variant: 'secondary', size: 'sm' })"
        :disabled="busy"
        @click="emit('back')"
      >
        <ArrowLeft :size="15" /> Back
      </button>
    </div>
  </form>
</template>
