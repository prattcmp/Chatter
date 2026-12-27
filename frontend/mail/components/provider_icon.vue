<script setup lang="ts">
/**
 * Which kind of mail account this is, at a glance: the provider's own mark
 * for Gmail, Microsoft, Yahoo and Proton Mail; an envelope for any other IMAP server.
 * The marks are drawn inline (no image requests), in the providers' colors,
 * so they read the same in light and dark themes.
 */
import { Mail } from '@lucide/vue'
import type { MailProvider } from '~/mail/lib/mail'

withDefaults(defineProps<{ provider: MailProvider; size?: number }>(), { size: 18 })
</script>

<template>
  <!-- Gmail's four-color M. -->
  <svg
    v-if="provider === 'google'"
    :width="size"
    :height="size"
    viewBox="52 42 88 66"
    aria-hidden="true"
    class="shrink-0"
  >
    <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
    <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
    <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
    <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
    <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
  </svg>
  <!-- Microsoft's four squares. -->
  <svg
    v-else-if="provider === 'microsoft'"
    :width="size"
    :height="size"
    viewBox="0 0 23 23"
    aria-hidden="true"
    class="shrink-0"
  >
    <path fill="#f25022" d="M1 1h10v10H1z" />
    <path fill="#7fba00" d="M12 1h10v10H12z" />
    <path fill="#00a4ef" d="M1 12h10v10H1z" />
    <path fill="#ffb900" d="M12 12h10v10H12z" />
  </svg>
  <!-- Yahoo's Y and exclamation mark, drawn plainly. -->
  <svg
    v-else-if="provider === 'yahoo'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    aria-hidden="true"
    class="shrink-0"
  >
    <rect width="24" height="24" rx="5" fill="#6001d2" />
    <path fill="#fff" d="M3.5 7h3.6l2.2 5.3L11.5 7H15l-5.2 12.5H6.3l1.5-3.5z" />
    <path fill="#fff" d="M17.2 4.5h3.700L18.3 13h-3.400z" transform="translate(-.4)" />
    <circle cx="16.2" cy="15.8" r="1.9" fill="#fff" />
  </svg>
  <!-- Proton Mail's envelope (shape from Simple Icons, CC0). -->
  <svg
    v-else-if="provider === 'proton'"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    aria-hidden="true"
    class="shrink-0"
  >
    <path
      fill="#6d4aff"
      d="m15.24 8.998 3.656-3.073v15.81H2.482C1.11 21.735 0 20.609 0 19.223V6.944l7.58 6.38a2.186 2.186 0 0 0 2.871-.042l4.792-4.284h-.003zm-5.456 3.538 1.809-1.616a2.438 2.438 0 0 1-1.178-.533L.905 2.395A.552.552 0 0 0 0 2.826v2.811l8.226 6.923a1.186 1.186 0 0 0 1.558-.024zM23.871 2.463a.551.551 0 0 0-.776-.068l-3.199 2.688v16.653h1.623c1.371 0 2.481-1.127 2.481-2.513V2.824a.551.551 0 0 0-.129-.36z"
    />
  </svg>
  <Mail v-else :size="size" class="shrink-0 text-muted" aria-hidden="true" />
</template>
