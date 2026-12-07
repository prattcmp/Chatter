<script setup lang="ts">
/**
 * Settings → Phone number. Enter a number (with its country code), then the
 * code texted to it. People who start a chat with that number reach you,
 * so it's saved only once the code comes back.
 */
import { Form, Link } from '@adonisjs/inertia/vue'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
defineProps<{ phone: string | null; pendingPhone: string | null }>()
</script>

<template>
  <Section
    v-if="!pendingPhone"
    :title="phone ? 'Change your phone number' : 'Add a phone number'"
    description="People who know your number can start a chat with you by typing it. We'll text you a code to check it's yours. Your number is never shown to anyone. US and Canadian numbers only, for now."
  >
    <Form
      v-slot="{ processing, errors }"
      route="phone.send_code"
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
          placeholder="+1 555 123 4567"
          autofocus
          :class="field.input"
          :aria-invalid="errors.phone ? 'true' : 'false'"
        />
        <span v-if="errors.phone" :class="field.error" data-testid="phone-error">
          {{ errors.phone }}
        </span>
      </div>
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
    <Form v-slot="{ processing, errors }" route="phone.verify" class="flex max-w-sm flex-col gap-4">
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
        <button type="submit" :class="button()" :disabled="processing">Add number</button>
      </div>
    </Form>
    <Form v-slot="{ processing }" route="phone.cancel" class="mt-4">
      <button type="submit" :class="link" :disabled="processing">
        Use a different number, or send a new code
      </button>
    </Form>
  </Section>
</template>
