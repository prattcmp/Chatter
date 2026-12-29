<script setup lang="ts">
// "Confirm it's you" before a security change, when the last sign-in is more
// than a few minutes old. Offers whatever the account has: its password, an
// authenticator code, or an emailed link (a texted code for phone-only
// accounts, which have no email).
// The password never leaves the browser: it signs a one-time challenge.
import { computed, ref } from 'vue'
import { Form } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { urlFor } from '~/client'
import { usePasswordForm } from '~/composables/use_password_form'
import { type Challenge, signFor } from '~/lib/password'
import { button, field } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
const props = defineProps<{
  /** Reached to replace a forgotten password: lead with the other ways. */
  forgot?: boolean
  email: string | null
  passwordId: string
  /** Phone-only accounts: a texted code instead of an emailed link. */
  canText: boolean
  textSent: boolean
  hasPassword: boolean
  hasTwoFactor: boolean
  challenge: Challenge | null
}>()

/** The password field, unless it was forgotten and there is another way to confirm. */
const showPassword = computed(
  () =>
    props.hasPassword && (!props.forgot || !(props.email || props.hasTwoFactor || props.canText))
)
const password = ref('')
const code = ref('')
const { processing, errors, submit } = usePasswordForm()

function confirm() {
  submit(urlFor('security.store_confirm'), async () => {
    const data: Record<string, unknown> = {}
    if (code.value.trim()) data.code = code.value.trim()
    if (showPassword.value && props.challenge && password.value) {
      const { signature } = await signFor(
        password.value,
        props.passwordId,
        props.challenge,
        'confirm'
      )
      data.signature = signature
    }
    return data
  })
}
</script>

<template>
  <Section
    title="Confirm it's you"
    description="Security changes need a quick check that it's really you."
  >
    <p
      v-if="hasPassword && !showPassword"
      class="mb-4 max-w-sm text-sm text-pretty text-muted"
      data-testid="confirm-forgot-note"
    >
      You're replacing a password you forgot, so confirm another way.
      <template v-if="email"> Open the link in this browser to return to where you were. </template>
    </p>
    <form
      v-if="showPassword || hasTwoFactor || textSent"
      :action="urlFor('security.store_confirm')"
      method="post"
      class="flex max-w-sm flex-col gap-4"
      @submit.prevent="confirm"
    >
      <div v-if="showPassword" :class="field.wrapper">
        <label :class="field.label" for="password">Password</label>
        <input
          id="password"
          v-model="password"
          name="password"
          type="password"
          :class="field.input"
          autocomplete="current-password"
          autofocus
          :aria-invalid="errors.password ? 'true' : 'false'"
        />
      </div>

      <div v-if="hasTwoFactor || textSent" :class="field.wrapper">
        <label :class="field.label" for="code">
          {{
            textSent
              ? showPassword
                ? 'Or the code we texted you'
                : 'Code we texted you'
              : showPassword
                ? 'Or a code from your authenticator app'
                : 'Code from your app'
          }}
        </label>
        <input
          id="code"
          v-model="code"
          name="code"
          type="text"
          :class="field.input"
          autocomplete="one-time-code"
          placeholder="123456"
        />
      </div>

      <span v-if="errors.password" :class="field.error">{{ errors.password }}</span>

      <div>
        <button type="submit" :class="button()" :disabled="processing">
          {{ processing ? 'One moment…' : 'Confirm' }}
        </button>
      </div>
    </form>

    <Form v-if="email" v-slot="{ processing: sending }" route="security.send_confirm_link">
      <button
        type="submit"
        :class="button({ variant: showPassword || hasTwoFactor ? 'secondary' : 'primary' })"
        :disabled="sending"
        data-testid="confirm-email-link"
      >
        {{ showPassword || hasTwoFactor ? 'Email me a link instead' : 'Email me a link' }}
      </button>
    </Form>
    <Form v-else-if="canText" v-slot="{ processing: sending }" route="security.send_confirm_text">
      <button type="submit" :class="button({ variant: 'secondary' })" :disabled="sending">
        {{ textSent ? 'Text me a new code' : 'Text me a code' }}
      </button>
    </Form>
  </Section>
</template>
