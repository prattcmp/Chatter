<script setup lang="ts">
// Optional step after signing up: two-factor authentication, with an
// authenticator app or text messages. A password is created when turning
// on encryption, where it also unlocks the keys.
import AuthLayout from '~/layouts/auth.vue'
import { Link } from '~/components/navigation'

import { auth, button, link } from '~/styles'

defineOptions({ layout: AuthLayout })
defineProps<{ hasTwoFactor: boolean; canText: boolean }>()
</script>

<template>
  <h1 :class="auth.title">Secure your account</h1>
  <p :class="auth.subtitle">
    Optional. Two-factor authentication asks for a code when you sign in, from an authenticator
    app<template v-if="canText"> or a text message</template>.
  </p>

  <div v-if="!hasTwoFactor" :class="auth.form">
    <Link route="security.setup_two_factor" :class="button({ block: true })">
      Use an authenticator app
    </Link>
    <Link
      v-if="canText"
      route="two_factor_sms.show"
      :class="button({ variant: 'secondary', block: true })"
    >
      Use text (SMS) messages
    </Link>
  </div>

  <p :class="auth.footer">
    <Link route="chats" :class="link">Skip for now</Link>
  </p>
</template>
