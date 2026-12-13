<script setup lang="ts">
// Shown once, right after 2FA is turned on. The codes are only stored hashed.
import { Link } from '~/components/navigation'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Section from '~/components/section.vue'
import { button } from '~/styles'

defineOptions({ layout: [AppLayout, SettingsLayout] })
defineProps<{ recoveryCodes: string[] }>()
</script>

<template>
  <Section
    title="Save your recovery codes"
    description="Two-factor authentication is on. If you lose your phone or authenticator app (or a text never arrives), each of these codes signs you in once. Store them somewhere safe: they won't be shown again."
  >
    <ul
      class="grid max-w-sm grid-cols-2 gap-x-6 gap-y-2 rounded-ui border border-line-2 bg-paper p-4 font-mono text-sm"
    >
      <li v-for="code in recoveryCodes" :key="code">{{ code }}</li>
    </ul>

    <div>
      <Link route="chats" :class="button()">I've saved them</Link>
    </div>
  </Section>
</template>
