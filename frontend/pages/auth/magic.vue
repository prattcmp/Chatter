<script setup lang="ts">
// Opened from an emailed magic link. When this browser asked for the link,
// the page submits itself as soon as it loads, so the user goes straight back
// to where they were. A link opened anywhere else waits for a click: someone
// could ask for a link with their own email and send it on, and signing in
// without asking would quietly put the user in that person's account.
//
// The token is only used by the POST: email security scanners fetch links
// but don't run this script, so they can't use up the link. The button stays
// as a fallback in case the automatic submit doesn't go through.
import { onMounted, ref } from 'vue'
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { auth, button, link } from '~/styles'

defineOptions({ layout: AuthLayout })
const props = defineProps<{
  token: string
  email: string
  autoSubmit?: boolean
  signedInAs?: string | null
}>()

const submitButton = ref<HTMLButtonElement | null>(null)

onMounted(() => {
  if (props.autoSubmit) submitButton.value?.form?.requestSubmit()
})
</script>

<template>
  <template v-if="autoSubmit">
    <h1 :class="auth.title">Signing you in…</h1>
    <p :class="auth.subtitle">
      Signing in as <strong>{{ email }}</strong>.
    </p>
  </template>
  <template v-else>
    <h1 :class="auth.title">Sign in as {{ email }}?</h1>
    <p :class="auth.subtitle">
      Continue only if <strong>{{ email }}</strong> is your email and you asked for this link.
      <template v-if="signedInAs && signedInAs !== email">
        You're signed in as <strong>{{ signedInAs }}</strong> here, and continuing switches
        accounts.
      </template>
    </p>
  </template>

  <Form v-slot="{ processing }" route="magic_link.store" :params="{ token }">
    <div :class="auth.form">
      <button
        ref="submitButton"
        type="submit"
        :class="button({ block: true })"
        :disabled="processing"
      >
        {{ processing ? 'One moment…' : 'Continue' }}
      </button>
    </div>
  </Form>

  <p :class="auth.footer">
    Not you?
    <Link route="auth_entry.create" :class="link">Use a different email</Link>
  </p>
</template>
