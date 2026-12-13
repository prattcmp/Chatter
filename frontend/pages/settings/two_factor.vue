<script setup lang="ts">
// Enrolling in 2FA: scan the QR code (or type the key), then confirm with a code.
import { Form, Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button, field, link } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
// qrSvg is SVG markup generated on the server from the secret.
defineProps<{ qrSvg: string; manualKey: string }>()
</script>

<template>
  <Section
    title="Set up two-factor authentication"
    description="Scan the QR code with an authenticator app (such as 1Password, Google Authenticator, or Authy), then enter the 6-digit code it shows."
  >
    <div class="flex flex-wrap items-start gap-6">
      <!-- Safe: qrSvg is generated on the server by the qrcode library, never user input. -->
      <!-- eslint-disable vue/no-v-html -->
      <div
        class="size-44 rounded-ui border border-line-2 bg-white p-3 text-black [&_svg]:size-full"
        v-html="qrSvg"
      />
      <!-- eslint-enable vue/no-v-html -->
      <div class="flex flex-col gap-1.5">
        <span :class="field.label">Or enter this key</span>
        <code
          class="rounded-[6px] border border-line-2 bg-paper px-2 py-1 font-mono text-[13px] tracking-wide"
        >
          {{ manualKey }}
        </code>
      </div>
    </div>

    <Form
      v-slot="{ processing, errors }"
      route="security.enable_two_factor"
      class="flex max-w-sm flex-col gap-4"
    >
      <div :class="field.wrapper">
        <label :class="field.label" for="code">Code from your app</label>
        <input
          id="code"
          name="code"
          type="text"
          inputmode="numeric"
          :class="field.input"
          autocomplete="one-time-code"
          placeholder="123456"
          autofocus
          :aria-invalid="errors.code ? 'true' : 'false'"
        />
        <span v-if="errors.code" :class="field.error">{{ errors.code }}</span>
      </div>
      <div class="flex items-center gap-4">
        <button type="submit" :class="button()" :disabled="processing">Turn on</button>
        <Link route="security.show" :class="link">Cancel</Link>
      </div>
    </Form>
  </Section>
</template>
