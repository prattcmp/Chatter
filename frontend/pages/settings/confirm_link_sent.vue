<script setup lang="ts">
// After "Email me a link" on the confirm page. Using the link signs in again,
// which counts as confirming, and returns to the page you were on.
import { Form } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button } from '~/styles'
import { useCountdown } from '~/composables/use_countdown'

defineOptions({ layout: [AppLayout, SettingsLayout] })
// At most one link per email per minute; `resendIn` is the time left.
const props = defineProps<{ email: string; resendIn: number }>()
const wait = useCountdown(() => props.resendIn)
</script>

<template>
  <Section
    title="Check your inbox"
    :description="`We sent a link to ${email}. Open it in this browser to continue.`"
  >
    <Form v-slot="{ processing }" route="security.send_confirm_link">
      <button
        type="submit"
        :class="button({ variant: 'secondary' })"
        :disabled="processing || wait > 0"
      >
        {{ processing ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend link' }}
      </button>
    </Form>
  </Section>
</template>
