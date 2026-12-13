<script setup lang="ts">
// /login/verify: the 2FA step for accounts that have it on. Accepts a code
// from the authenticator app, a texted code, or one of the recovery codes.
// Text-only accounts are texted a code on arrival; others can ask for one.
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { auth, button, field, link } from '~/styles'

defineOptions({ layout: AuthLayout })
const props = defineProps<{
  hasAuthenticator: boolean
  canText: boolean
  phoneEnding: string | null
  textSent: boolean
  textFailed: boolean
}>()

function instructions() {
  if (props.textFailed)
    return "We couldn't text you a code. Enter one of your recovery codes, or try texting again."
  const sent = props.textSent
    ? `We texted a code to your number ending in ${props.phoneEnding}. `
    : ''
  if (props.hasAuthenticator)
    return `${sent}Enter the 6-digit code from your authenticator app${props.textSent ? ' or the text' : ''}, or one of your recovery codes.`
  // Text-only two-factor while this server can't text.
  if (!props.canText) return 'Text messages are turned off here. Enter one of your recovery codes.'
  return `${sent}Enter the 6-digit code, or one of your recovery codes.`
}
</script>

<template>
  <h1 :class="auth.title">Two-factor authentication</h1>
  <p :class="auth.subtitle" data-testid="verify-instructions">{{ instructions() }}</p>

  <Form v-slot="{ processing, errors }" route="auth_entry.store_verify">
    <div :class="auth.form">
      <div :class="field.wrapper">
        <label :class="field.label" for="code">Code</label>
        <input
          id="code"
          name="code"
          type="text"
          :class="field.input"
          autocomplete="one-time-code"
          inputmode="text"
          placeholder="123456"
          autofocus
          :aria-invalid="errors.code ? 'true' : 'false'"
        />
        <span v-if="errors.code" :class="field.error">{{ errors.code }}</span>
      </div>

      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'Checking…' : 'Verify' }}
      </button>
    </div>
  </Form>

  <Form v-if="canText" v-slot="{ processing }" route="auth_entry.send_text" class="mt-3">
    <button type="submit" :class="link" :disabled="processing" data-testid="text-me-a-code">
      {{ textSent ? 'Text me a new code' : 'Text me a code instead' }}
    </button>
  </Form>

  <p :class="auth.footer">
    <Link route="auth_entry.create" :class="link">Start over</Link>
  </p>
</template>
