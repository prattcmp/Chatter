<script setup lang="ts">
/**
 * Settings → Security → Text message codes. Enter a number, then the code
 * texted to it. "Also let people message me at this number" (on by default)
 * makes it the number people can start a chat with you at, too.
 */
import { Form, Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
defineProps<{ suggestedPhone: string | null; pendingPhone: string | null }>()
</script>

<template>
  <Section
    v-if="!pendingPhone"
    title="Set up text message codes"
    description="Signing in will also ask for a code we text to this number. US and Canadian numbers only, for now."
  >
    <Form
      v-slot="{ processing, errors }"
      route="two_factor_sms.send_code"
      class="flex max-w-sm flex-col gap-4"
    >
      <div :class="field.wrapper">
        <label :class="field.label" for="phone">Phone number</label>
        <input
          id="phone"
          name="phone"
          type="tel"
          inputmode="tel"
          autocomplete="tel"
          placeholder="(555) 123-4567"
          :value="suggestedPhone ?? ''"
          autofocus
          :class="field.input"
          :aria-invalid="errors.phone ? 'true' : 'false'"
        />
        <span v-if="errors.phone" :class="field.error" data-testid="phone-error">
          {{ errors.phone }}
        </span>
      </div>
      <label class="flex items-start gap-2.5 text-sm text-ink">
        <input
          type="checkbox"
          name="shareForMessaging"
          value="true"
          checked
          class="mt-0.5 size-4 accent-[var(--brand)]"
        />
        <span>
          Also let people message me at this number
          <span class="block text-[13px] text-muted">
            People who know it can start a chat with you by typing it. It's never shown to anyone.
          </span>
        </span>
      </label>
      <div class="flex items-center gap-4">
        <button type="submit" :class="button()" :disabled="processing">
          {{ processing ? 'Sending…' : 'Text me a code' }}
        </button>
        <Link route="security.show" :class="link">Cancel</Link>
      </div>
    </Form>
  </Section>

  <Section
    v-else
    title="Enter the code"
    :description="`We texted a 6-digit code to ${pendingPhone}. It expires in 10 minutes.`"
  >
    <Form
      v-slot="{ processing, errors }"
      route="two_factor_sms.verify"
      class="flex max-w-sm flex-col gap-4"
    >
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
      <div>
        <button type="submit" :class="button()" :disabled="processing">Turn on</button>
      </div>
    </Form>
    <Form v-slot="{ processing }" route="two_factor_sms.cancel" class="mt-4">
      <button type="submit" :class="link" :disabled="processing">
        Use a different number, or send a new code
      </button>
    </Form>
  </Section>
</template>
