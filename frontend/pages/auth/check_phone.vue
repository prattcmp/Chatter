<script setup lang="ts">
// /login/code: after a code is texted to the number entered on /login. The
// right code signs in to the account with that number, or makes a new one.
// The page is the same either way, so it never reveals which. `resendIn` is
// how long until another code can be sent; it grows with each one.
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { formatWait } from '@shared/wait'
import { auth, button, field, link } from '~/styles'
import { useCountdown } from '~/composables/use_countdown'

defineOptions({ layout: AuthLayout })
const props = defineProps<{ phone: string; codePending: boolean; resendIn: number }>()
const wait = useCountdown(() => props.resendIn)
</script>

<template>
  <h1 :class="auth.title">Check your texts</h1>
  <p :class="auth.subtitle">
    <template v-if="codePending">
      We texted a 6-digit code to <strong>{{ phone }}</strong>. It expires in 10 minutes.
    </template>
    <template v-else>That code has expired. Send a new one to {{ phone }}.</template>
  </p>

  <Form v-slot="{ processing, errors }" route="auth_entry.store_code">
    <div :class="auth.form">
      <div :class="field.wrapper">
        <label :class="field.label" for="code">Code</label>
        <input
          id="code"
          name="code"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          placeholder="123456"
          autofocus
          :class="field.input"
          :aria-invalid="errors.code ? 'true' : 'false'"
        />
        <span v-if="errors.code" :class="field.error">{{ errors.code }}</span>
      </div>

      <button type="submit" :class="['mt-1', button({ block: true })]" :disabled="processing">
        {{ processing ? 'One moment…' : 'Continue' }}
      </button>
    </div>
  </Form>

  <Form v-slot="{ processing, errors }" route="auth_entry.store_phone">
    <input type="hidden" name="phone" :value="phone" />
    <p :class="auth.footer">
      Didn't get it?
      <span v-if="wait > 0">You can send a new code in {{ formatWait(wait) }}.</span>
      <button v-else type="submit" :class="link" :disabled="processing">Send a new code</button>
    </p>
    <p v-if="errors.phone && wait === 0" :class="field.error">{{ errors.phone }}</p>
  </Form>

  <!-- Offered for every number, so this page never reveals whether an account exists. -->
  <p :class="auth.footer">
    Have a password already?
    <Link route="session.create" :class="link">Use your password instead</Link>
  </p>

  <p :class="auth.footer">
    Wrong number?
    <Link route="auth_entry.create" :qs="{ method: 'phone' }" :class="link">
      Use a different number
    </Link>
    or
    <Link route="auth_entry.create" :qs="{ method: 'email' }" :class="link">use your email</Link>
  </p>
</template>
