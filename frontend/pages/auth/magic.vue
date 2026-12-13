<script setup lang="ts">
// Opened from an emailed magic link. The page submits itself as soon as it
// loads, so the user goes straight back to where they were. The token is only
// used by that POST: email security scanners fetch links but don't run this
// script, so they can't use up the link. The button stays as a fallback in
// case the automatic submit doesn't go through.
import { onMounted, ref } from 'vue'
import AuthLayout from '~/layouts/auth.vue'
import { Form, Link } from '~/components/navigation'

import { auth, button, link } from '~/styles'

defineOptions({ layout: AuthLayout })
defineProps<{ token: string; email: string }>()

const submitButton = ref<HTMLButtonElement | null>(null)

onMounted(() => {
  submitButton.value?.form?.requestSubmit()
})
</script>

<template>
  <h1 :class="auth.title">Signing you in…</h1>
  <p :class="auth.subtitle">
    Signing in as <strong>{{ email }}</strong>.
  </p>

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
