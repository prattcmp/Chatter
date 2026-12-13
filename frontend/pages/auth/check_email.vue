<script setup lang="ts">
// Shown after a magic link is sent. Resending re-submits the same email; the
// server sends at most one link per email per minute, and `resendIn` says how
// long until the next one can go out.
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { auth, button, link } from '~/styles'
import { useCountdown } from '~/composables/use_countdown'

defineOptions({ layout: AuthLayout })
const props = defineProps<{ email: string; resendIn: number }>()
const wait = useCountdown(() => props.resendIn)
</script>

<template>
  <h1 :class="auth.title">Check your inbox</h1>
  <p :class="auth.subtitle">
    We sent a link to <strong>{{ email }}</strong>. Click it to continue. It expires after a few
    minutes and only works once.
  </p>

  <Form v-slot="{ processing }" route="auth_entry.store">
    <div :class="auth.form">
      <input type="hidden" name="email" :value="email" />
      <button
        type="submit"
        :class="button({ variant: 'secondary', block: true })"
        :disabled="processing || wait > 0"
      >
        {{ processing ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend link' }}
      </button>
    </div>
  </Form>

  <!-- Offered for every email, so this page never reveals whether an account exists. -->
  <p :class="auth.footer">
    Have a password already?
    <Link route="session.create" :class="link">Use your password instead</Link>
  </p>

  <p :class="auth.footer">
    Wrong email address?
    <Link route="auth_entry.create" :class="link">Use a different email</Link>
  </p>
</template>
