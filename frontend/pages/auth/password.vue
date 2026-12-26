<script setup lang="ts">
// /login/password: for accounts that have a password. The email or number comes from /login.
// The password never leaves the browser: it signs a one-time challenge.
import { ref } from 'vue'
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'
import { urlFor } from '~/client'
import SavePassword from '~/components/save_password.vue'
import { usePasswordForm } from '~/composables/use_password_form'
import { useSavedPassword } from '~/composables/use_saved_password'
import { type Challenge, rememberUnlock, signFor } from '~/lib/password'
import { useEmailLinkChallenge } from '~/composables/use_email_link_challenge'

import { auth, button, field, link } from '~/styles'

defineOptions({ layout: AuthLayout })
const props = defineProps<{
  via: 'email' | 'phone'
  /** The email or number as typed on /login, for showing. */
  identifier: string
  /** What the password is salted with (see shared/e2ee/password.ts). */
  passwordId: string
  challenge: Challenge
}>()
// The desktop app: an emailed link, opened in the browser, signs the app in too.
const { appChallenge, appHandback } = useEmailLinkChallenge()

const password = ref('')
const { processing, errors, submit } = usePasswordForm()
const { offered, saved, wanted, read, saveIfWanted } = useSavedPassword(() => props.passwordId)

async function useSaved() {
  const found = await read()
  if (!found) return
  password.value = found
  signIn()
}

function signIn() {
  let derived: Awaited<ReturnType<typeof signFor>> | null = null
  submit(
    urlFor('session.store'),
    async () => {
      derived = await signFor(password.value, props.passwordId, props.challenge, 'login')
      return { signature: derived.signature }
    },
    {
      // Lets the encryption gate unlock without asking for the password again.
      onSuccess: () => {
        if (derived) rememberUnlock(props.passwordId, derived.keys)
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

  <form :action="urlFor('session.store')" method="post" @submit.prevent="signIn">
    <div :class="auth.form">
      <!-- Lets password managers associate the password with the account. -->
      <input
        :type="via === 'phone' ? 'tel' : 'email'"
        name="username"
        :value="identifier"
        autocomplete="username"
        hidden
      />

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
          autofocus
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

  <Form v-if="via === 'email'" v-slot="{ processing: sending }" route="session.send_link">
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
