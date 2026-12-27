<script setup lang="ts">
/**
 * Whether a mailbox is Private or Always on, and changing that. Nothing
 * changes until the person has read what will, agreed, and signed in where the
 * mailbox goes: this device for Private, the server for Always on.
 */
import { computed, ref } from 'vue'
import { toast } from 'vue-sonner'
import EncryptFirst from '~/mail/components/settings/encrypt_first.vue'
import TextField from '~/mail/components/text_field.vue'
import { accounts, PROVIDER_LABELS, type MailAccount } from '~/mail/lib/mail'
import { appState } from '~/mail/lib/app_state'
import { canSignInHere, fetchesMail } from '~/mail/lib/device_mail'
import { useE2ee } from '~/composables/use_e2ee'
import { encryption } from '~/mail/lib/encryption_state'
import { MODES, modeName, modeOf } from '~/mail/lib/mailbox_modes'
import { device } from '~/mail/lib/platform'
import { button, field } from '~/styles'

const props = defineProps<{ account: MailAccount }>()
const emit = defineEmits<{ switched: [] }>()

const mode = computed(() => modeOf(props.account))
/** Where it would go. */
const other = computed(() => (mode.value === 'private' ? 'always-on' : 'private'))
const step = ref<'closed' | 'encrypt' | 'agree'>('closed')
const busy = ref(false)
const password = ref('')

/** Signed in to on the provider's own page, where it's going. */
const oauth = computed(() => {
  const { provider } = props.account
  if (provider === 'google' || provider === 'microsoft') return provider
  const onItsPage = other.value === 'always-on' && appState.mail?.providers?.yahoo === 'oauth'
  return provider === 'yahoo' && onItsPage ? provider : null
})
/** Yahoo's are known: only the app password is asked for. */
const yahoo = computed(() => props.account.provider === 'yahoo')
/** Another provider's servers: only known where the mailbox was fetched from. */
const servers = ref({
  imapHost: props.account.imapHost ?? '',
  smtpHost: props.account.smtpHost ?? '',
  user: props.account.imapUsername ?? props.account.emailAddress,
})

/** Why it can't be switched from here, if it can't. */
const blocked = computed(() => {
  if (props.account.provider === 'proton') {
    return 'Proton Mail is Always on only: Proton Mail Bridge fetches and sends it on the Chatter server.'
  }
  if (other.value !== 'private') return null
  if (canSignInHere(props.account.provider)) return null
  if (!fetchesMail) return 'To make it Private, open Chatter’s iPhone or computer app.'
  if (oauth.value) {
    return `Private isn't set up for ${PROVIDER_LABELS[oauth.value]} in this app yet.`
  }
  return null
})

const changes = computed(() => {
  if (other.value === 'always-on') {
    return [
      'The Chatter server signs in to the mailbox, keeps that sign-in, and sees each message as it passes through.',
      'It fetches the mailbox again from your mail server. Labels and snoozes on its mail here don’t carry over.',
      'It fetches and sends while your devices are off, scheduled mail too.',
    ]
  }
  const here = `This ${device} signs in to the mailbox. Your other devices each sign in once, in this same place.`
  if (mode.value === 'this-computer') {
    return [
      here,
      'Your devices share it through sealed pieces on the Chatter server, which can’t tell what’s in them.',
      'It’s fetched again from your mail server. Labels and snoozes on the copies kept here don’t carry over.',
    ]
  }
  return [
    here,
    'The Chatter server deletes the sign-in it has and its copies of this mailbox’s mail, and stops fetching and sending.',
    `This ${device} fetches the mail again from your mail server. Drafts come along. Labels and snoozes don’t. Mail that’s only in Chatter, not on your mail server, stays on the Chatter server, encrypted.`,
    MODES.private.cost,
  ]
})

const { status: keysStatus } = useE2ee()
const keysOnly = computed(() => other.value === 'private')

function begin() {
  const ready = keysOnly.value ? keysStatus.value === 'ready' : encryption.keyId
  step.value = ready ? 'agree' : 'encrypt'
}

async function agree() {
  busy.value = true
  try {
    const { account } = props
    const typed = { password: password.value, ...servers.value }
    const done =
      other.value === 'always-on'
        ? await accounts.makeAlwaysOn(account, typed)
        : await accounts.makePrivate(account, typed)
    if (!done) return
    toast.success(`${account.label} is ${MODES[other.value].name} now.`)
    emit('switched')
  } catch (error) {
    toast.error((error as Error).message)
  } finally {
    password.value = ''
    busy.value = false
  }
}
</script>

<template>
  <section class="rounded-lg border border-line px-4 py-3" data-testid="switch-mode">
    <h3 class="text-sm font-medium">{{ modeName(account) }}</h3>
    <p class="mt-1 text-px-13 text-muted">
      <template v-if="mode === 'this-computer'">
        Its mail and sign-in are only on this computer. New mailboxes can't be added this way
        anymore, but this one goes on working.
      </template>
      <template v-else>{{ MODES[mode].what }}</template>
    </p>
    <p v-if="blocked" class="mt-2 text-px-13 text-muted" data-testid="switch-blocked">
      {{ blocked }}
    </p>
    <button
      v-else-if="step === 'closed'"
      type="button"
      :class="['mt-3', button({ variant: 'secondary', size: 'sm' })]"
      data-testid="switch-begin"
      @click="begin"
    >
      Make it {{ MODES[other].name }}
    </button>
    <EncryptFirst
      v-else-if="step === 'encrypt'"
      class="mt-3"
      :keys-only="keysOnly"
      @done="step = 'agree'"
      @cancel="step = 'closed'"
    />
    <div v-else class="mt-3 flex flex-col gap-3" data-testid="switch-agree">
      <ul class="list-disc space-y-1 pl-5 text-px-13">
        <li v-for="change in changes" :key="change">{{ change }}</li>
      </ul>
      <template v-if="!oauth">
        <div v-if="!yahoo" class="grid gap-3 min-[560px]:grid-cols-2">
          <TextField v-model="servers.imapHost" label="Incoming server" name="switchImapHost" />
          <TextField
            v-model="servers.smtpHost"
            label="Outgoing server"
            hint="With another port than usual, add it: smtp.example.com:587."
            name="switchSmtpHost"
          />
        </div>
        <TextField
          v-if="!yahoo"
          v-model="servers.user"
          label="User name"
          name="switchUser"
          autocomplete="off"
        />
        <TextField
          v-model="password"
          :label="yahoo ? 'Yahoo app password' : 'The mailbox\'s password'"
          name="switchPassword"
          type="password"
          autocomplete="off"
          :hint="`${yahoo ? 'The one you have, or a new one from Yahoo.' : 'Often an app password.'} It's asked for again because no saved one is ever handed over.`"
        />
      </template>
      <p v-else :class="field.hint">
        You sign in with
        {{ { google: 'Google', microsoft: 'Microsoft', yahoo: 'Yahoo' }[oauth] }} next.
      </p>
      <div class="flex flex-wrap gap-2">
        <button
          type="button"
          :class="button({ size: 'sm' })"
          :disabled="
            busy || (!oauth && (!password || !(yahoo || (servers.imapHost && servers.smtpHost))))
          "
          data-testid="switch-confirm"
          @click="agree"
        >
          {{ busy ? 'Signing in…' : `Make it ${MODES[other].name}` }}
        </button>
        <button
          type="button"
          :class="button({ variant: 'secondary', size: 'sm' })"
          :disabled="busy"
          @click="step = 'closed'"
        >
          Cancel
        </button>
      </div>
    </div>
  </section>
</template>
