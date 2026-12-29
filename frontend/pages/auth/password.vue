<script setup lang="ts">
// /login/password: for accounts that have a password. The email or number comes from /login.
// The password never leaves the browser: it signs a one-time challenge.
import { computed, ref, watch } from 'vue'
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'
import { urlFor } from '~/client'
import SavePassword from '~/components/save_password.vue'
import { usePasswordForm } from '~/composables/use_password_form'
import { useSavedPassword } from '~/composables/use_saved_password'
import { type Challenge, rememberUnlock, signFor } from '~/lib/password'
import { typedPasswordId } from '@shared/password_id'
import { useEmailLinkChallenge } from '~/composables/use_email_link_challenge'

import { auth, button, field, link } from '~/styles'

defineOptions({ layout: AuthLayout })
const props = defineProps<{
  via: 'email' | 'phone'
  /** The email or number as typed on /login, for showing. */
  identifier: string
  /** What the password is salted with, if they signed up with this (see shared/e2ee/password.ts). */
  passwordId: string
  /** What they did sign up with, when it's something else and we may say so. */
  signedUpWith?: 'email' | 'phone' | null
  /** By phone: whether a link can go to the account's own email. */
  canEmailLink?: boolean
  challenge: Challenge
}>()
// The desktop app: an emailed link, opened in the browser, signs the app in too.
const { appChallenge, appHandback } = useEmailLinkChallenge()

/**
 * A password goes with the email or number the account signed up with. The
 * server can't say which that was without giving away who has an account, so
 * anyone can type another one here.
 */
const elsewhere = ref(Boolean(props.signedUpWith))
const signedUpAs = ref('')
const passwordId = computed(() =>
  elsewhere.value ? typedPasswordId(signedUpAs.value) : props.passwordId
)
const signedUpLabel = {
  email: 'Email you signed up with',
  phone: 'Phone number you signed up with',
  either: 'Email or phone number you signed up with',
}[props.signedUpWith ?? 'either']

const password = ref('')
const { processing, errors, submit } = usePasswordForm()
const { offered, saved, wanted, check, read, saveIfWanted } = useSavedPassword(
  () => passwordId.value ?? undefined
)
watch(passwordId, check)

async function useSaved() {
  const found = await read()
  if (!found) return
  password.value = found
  signIn()
}

function signIn() {
  let derived: Awaited<ReturnType<typeof signFor>> | null = null
  // As it is now: the field can change while the key is derived.
  const id = passwordId.value
  submit(
    urlFor('session.store'),
    async () => {
      derived = await signFor(password.value, id!, props.challenge, 'login')
      return { signature: derived.signature }
    },
    {
      check: () =>
        id
          ? null
          : { signedUpAs: 'Enter a full email address, or a US or Canadian phone number.' },
      // Lets the encryption gate unlock without asking for the password again.
      onSuccess: () => {
        if (derived) rememberUnlock(id!, derived.keys)
        saveIfWanted(password.value)
      },
    }
  )
}
</script>

<template>
  <h1 :class="auth.title">Welcome back</h1>
  <p :class="auth.subtitle">
    Signing in as <strong>{{ identifier }}</strong>.
    <Link route="auth_entry.create" :qs="{ method: via }" :class="link">
      Use a different {{ via === 'phone' ? 'number' : 'email' }}
    </Link>
  </p>
  <p v-if="signedUpWith" :class="[auth.subtitle, 'mt-3']" data-testid="signed-up-with">
    Your password goes with the {{ signedUpWith === 'email' ? 'email' : 'phone number' }} you signed
    up with, so enter that too.
  </p>

  <form :action="urlFor('session.store')" method="post" @submit.prevent="signIn">
    <div :class="auth.form">
      <!-- Lets password managers associate the password with the account. -->
      <input
        v-if="!elsewhere"
        :type="via === 'phone' ? 'tel' : 'email'"
        name="username"
        :value="identifier"
        autocomplete="username"
        hidden
      />
      <!-- Password managers saved the password under this one, so they can fill it in. -->
      <div v-else :class="field.wrapper">
        <label :class="field.label" for="signed-up-as">{{ signedUpLabel }}</label>
        <input
          id="signed-up-as"
          v-model="signedUpAs"
          name="username"
          :type="signedUpWith === 'phone' ? 'tel' : signedUpWith === 'email' ? 'email' : 'text'"
          :class="field.input"
          autocomplete="username"
          autocapitalize="off"
          spellcheck="false"
          autofocus
          :aria-invalid="errors.signedUpAs ? 'true' : 'false'"
        />
        <span v-if="errors.signedUpAs" :class="field.error">{{ errors.signedUpAs }}</span>
      </div>

      <div :class="field.wrapper">
        <label :class="field.label" for="password">Password</label>
        <input
          id="password"
          v-model="password"
          name="password"
          type="password"
          :class="field.input"
          autocomplete="current-password"
          placeholder="••••••••"
          :autofocus="!elsewhere"
          :aria-invalid="errors.password ? 'true' : 'false'"
        />
        <span v-if="errors.password" :class="field.error">{{ errors.password }}</span>
      </div>

      <SavePassword v-if="offered && (!saved || errors.password)" v-model="wanted" />

      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'One moment…' : 'Sign in' }}
      </button>
      <button
        v-if="saved"
        type="button"
        :class="button({ variant: 'secondary', block: true })"
        :disabled="processing"
        data-testid="use-saved-password"
        @click="useSaved"
      >
        Use saved password
      </button>
    </div>
  </form>

  <!-- Offered to everyone, so this page never reveals whether an account exists. -->
  <p v-if="!signedUpWith" :class="auth.footer">
    <template v-if="!elsewhere">Password not working?</template>
    <button
      type="button"
      :class="link"
      data-testid="signed-up-elsewhere"
      @click="elsewhere = !elsewhere"
    >
      {{
        elsewhere
          ? `I signed up with ${identifier}`
          : 'I signed up with a different email or number'
      }}
    </button>
  </p>

  <Form v-if="canEmailLink || via === 'email'" v-slot="{ processing: sending }" route="session.send_link">
    <input v-if="appChallenge" type="hidden" name="app_challenge" :value="appChallenge" />
    <input v-if="appHandback" type="hidden" name="app_handback" :value="appHandback" />
    <p :class="auth.footer">
      Prefer not to type it?
      <button type="submit" :class="link" :disabled="sending">
        Email me a sign-in link instead
      </button>
    </p>
  </Form>
</template>
