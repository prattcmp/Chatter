<script setup lang="ts">
// Opened from the link that adds an email (Settings → Email). Signed in to
// the account that asked for it, the page submits itself, so the email is
// added without a click. Signed in to any other account, it says so instead:
// the link only works for the account that asked.
//
// The link is only used by the POST: email security scanners fetch links
// but don't run this script, so they can't use it up. The button stays as a
// fallback in case the automatic submit doesn't go through.
import { onMounted, ref } from 'vue'
import { Form, Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
const props = defineProps<{ token: string; email: string; wrongAccount: boolean }>()

const submitButton = ref<HTMLButtonElement | null>(null)

onMounted(() => {
  if (!props.wrongAccount) submitButton.value?.form?.requestSubmit()
})
</script>

<template>
  <Section
    v-if="wrongAccount"
    title="This link is for another account"
    :description="`The link that adds ${email} works only in the account that asked for it. Sign in to that account, then open the link again.`"
  >
    <Link route="security.show" :class="link">Back to Settings</Link>
  </Section>

  <Section v-else title="Adding your email…" :description="`Adding ${email} to your account.`">
    <Form v-slot="{ processing }" route="sign_in_email.confirm" :params="{ token }">
      <button ref="submitButton" type="submit" :class="button()" :disabled="processing">
        {{ processing ? 'One moment…' : 'Add email' }}
      </button>
    </Form>
  </Section>
</template>
