<script setup lang="ts">
/**
 * From the link in an invite email ("<Name> is trying to chat with you").
 * Opening it changes nothing; the button does, so mail scanners that
 * prefetch links can't silence anyone. Shows no address: the URL only has
 * an HMAC of it (an email or a phone number).
 */
import { Form } from '~/components/navigation'
import AuthLayout from '~/layouts/auth.vue'
import { auth, button } from '~/styles'

defineOptions({ layout: AuthLayout })
defineProps<{ emailKey: string; stopped: boolean }>()
</script>

<template>
  <template v-if="!stopped">
    <h1 :class="auth.title">Stop invites?</h1>
    <p :class="auth.subtitle">
      You got this because someone tried to chat with you on Chatter. Stop these invites and you
      won't get them again, whoever writes to you. You can still sign up anytime.
    </p>
    <Form v-slot="{ processing }" route="invites.stop" :params="{ key: emailKey }">
      <div :class="auth.form">
        <button type="submit" :class="button({ block: true })" :disabled="processing">
          Stop invites
        </button>
      </div>
    </Form>
  </template>

  <template v-else>
    <h1 :class="auth.title">Invites stopped</h1>
    <p :class="auth.subtitle" role="status" data-testid="invites-stopped">
      You won't hear from us again when someone tries to chat with you on Chatter.
    </p>
    <Form v-slot="{ processing }" route="invites.resume" :params="{ key: emailKey }">
      <div :class="auth.form">
        <button
          type="submit"
          :class="button({ variant: 'secondary', block: true })"
          :disabled="processing"
        >
          Turn them back on
        </button>
      </div>
    </Form>
  </template>
</template>
