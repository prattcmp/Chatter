<script setup lang="ts">
/**
 * Connecting Yahoo Mail with an app password: a password Yahoo makes for one
 * app. Yahoo lets only apps it has approved read mail through its own
 * sign-in page, so this is the way in where the server has no such app. Also
 * for a new app password when the old one stopped working, or on another
 * device of someone whose mailbox is Private (`again`).
 */
import { ref } from 'vue'
import { ArrowLeft, ExternalLink } from '@lucide/vue'
import TextField from '~/mail/components/text_field.vue'
import ProviderIcon from '~/mail/components/provider_icon.vue'
import { ApiError } from '~/mail/lib/http'
import { accounts, type AccountHome, type MailAccount } from '~/mail/lib/mail'
import { device } from '~/mail/lib/platform'
import { button, field } from '~/styles'

const props = defineProps<{
  home: AccountHome
  /** Signing in again, to this one. */
  again?: MailAccount | null
}>()
/** A Private one is only a number. */
const emit = defineEmits<{ signedIn: [account: MailAccount | number]; back: [] }>()

const SECURITY_PAGE = 'https://login.yahoo.com/account/security'
const HELP_PAGE = 'https://help.yahoo.com/kb/SLN15241.html'

const emailAddress = ref(props.again?.emailAddress ?? '')
const password = ref('')
const busy = ref(false)
const error = ref('')

async function signIn() {
  busy.value = true
  error.value = ''
  try {
    const address = emailAddress.value.trim()
    const account = await accounts.yahooSignIn(address, password.value, props.home, props.again)
    if (account !== null) emit('signedIn', account)
  } catch (err) {
    error.value =
      err instanceof ApiError && err.fields.emailAddress
        ? 'That isn’t a full email address, like ada@yahoo.com.'
        : (err as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="flex flex-col gap-4" data-testid="yahoo-sign-in" @submit.prevent="signIn">
    <div class="flex items-start gap-2 text-px-13.5 text-muted">
      <ProviderIcon provider="yahoo" class="mt-0.5" />
      <div>
        <p>
          Yahoo lets Chatter in with an app password: one it makes just for Chatter, which you can
          delete there at any time. Your usual Yahoo password won't work here.
        </p>
        <ol class="mt-2 list-decimal space-y-1 pl-5">
          <li>
            Open
            <a
              :href="SECURITY_PAGE"
              target="_blank"
              rel="noopener noreferrer"
              class="inline-flex items-center gap-1 text-ink underline"
              >Yahoo's Account security page <ExternalLink :size="13" aria-hidden="true"
            /></a>
            and sign in.
          </li>
          <li>Under External connections, choose Create app password and name it Chatter.</li>
          <li>Choose Generate password, copy it, and paste it below.</li>
        </ol>
      </div>
    </div>
    <TextField
      v-model="emailAddress"
      label="Yahoo address"
      name="yahooAddress"
      type="email"
      autocomplete="email"
      placeholder="you@yahoo.com"
      required
    />
    <TextField
      v-model="password"
      label="App password"
      name="yahooAppPassword"
      type="password"
      autocomplete="off"
      required
    />
    <p v-if="error" :class="field.error" role="alert" data-testid="yahoo-error">
      {{ error }}
    </p>
    <p :class="field.hint">
      {{
        home === 'server'
          ? 'It’s kept encrypted on the Chatter server, which fetches and sends your mail.'
          : `It’s kept encrypted on this ${device}, and the Chatter server never sees it.${home === 'device' ? ' Your other devices each ask for one too: the same one works.' : ''}`
      }}
      No Create app password there?
      <a :href="HELP_PAGE" target="_blank" rel="noopener noreferrer" class="underline"
        >Yahoo doesn't offer it on every account</a
      >.
    </p>
    <div class="flex flex-wrap items-center gap-3">
      <button type="submit" :class="button({ size: 'sm' })" :disabled="busy">
        {{ busy ? 'Checking with Yahoo…' : 'Connect' }}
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
