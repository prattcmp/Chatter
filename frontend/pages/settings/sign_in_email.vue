<script setup lang="ts">
/**
 * Settings → Email. Enter an address, then open the link emailed to it,
 * signed in here. You can sign in with it afterward, and people who start a
 * chat with it reach you, so it's saved only once the link is opened.
 */
import { Form, Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button, field, link } from '~/styles'
import { useCountdown } from '~/composables/use_countdown'

defineOptions({ layout: [AppLayout, SettingsLayout] })
// At most one link per email per minute; `resendIn` is the time left.
const props = defineProps<{ email: string | null; pendingEmail: string | null; resendIn: number }>()
const wait = useCountdown(() => props.resendIn)
</script>

<template>
  <Section
    v-if="!pendingEmail"
    :title="email ? 'Change your email' : 'Add an email'"
    description="You'll be able to sign in with emailed links, and people who know your email can start a chat with you. We'll email you a link to check it's yours. Your email is never shown to anyone."
  >
    <Form
      v-slot="{ processing, errors }"
      route="sign_in_email.send_link"
      class="flex max-w-sm flex-col gap-4"
    >
      <div :class="field.wrapper">
        <label :class="field.label" for="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          inputmode="email"
          autocomplete="email"
          placeholder="you@example.com"
          autofocus
          :class="field.input"
          :aria-invalid="errors.email ? 'true' : 'false'"
        />
        <span v-if="errors.email" :class="field.error" data-testid="email-error">
          {{ errors.email }}
        </span>
      </div>
      <div class="flex items-center gap-4">
        <button type="submit" :class="button()" :disabled="processing">
          {{ processing ? 'Sending…' : 'Email me a link' }}
        </button>
        <Link route="security.show" :class="link">Cancel</Link>
      </div>
    </Form>
  </Section>

  <Section
    v-else
    title="Check your inbox"
    :description="`We sent a link to ${pendingEmail}. Open it while signed in to this account to add the email.`"
  >
    <Form v-slot="{ processing, errors }" route="sign_in_email.send_link">
      <input type="hidden" name="email" :value="pendingEmail" />
      <p v-if="errors.email" class="mb-3" :class="field.error" data-testid="email-error">
        {{ errors.email }}
      </p>
      <button
        type="submit"
        :class="button({ variant: 'secondary' })"
        :disabled="processing || wait > 0"
      >
        {{ processing ? 'Sending…' : wait > 0 ? `Resend in ${wait}s` : 'Resend link' }}
      </button>
    </Form>
    <Form v-slot="{ processing }" route="sign_in_email.cancel" class="mt-4">
      <button type="submit" :class="link" :disabled="processing">Use a different email</button>
    </Form>
  </Section>
</template>
