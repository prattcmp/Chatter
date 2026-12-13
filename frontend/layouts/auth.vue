<script setup lang="ts">
import { computed } from 'vue'
import { useAppState } from '~/lib/app_state'
import { apiUrl } from '~/lib/http'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'

const appState = useAppState()
const legal = computed(() => appState.legal)
</script>

<template>
  <div class="min-h-screen">
    <!-- Insets: clear of the status bar and home indicator in the iOS app. -->
    <div
      class="relative flex min-h-screen flex-col bg-card px-9 pt-[calc(30px+env(safe-area-inset-top))] pb-[calc(30px+env(safe-area-inset-bottom))]"
    >
      <div class="absolute top-[calc(22px+env(safe-area-inset-top))] right-[30px]">
        <ThemeToggle />
      </div>
      <div class="m-auto w-full max-w-[344px] py-5">
        <div class="mb-7 flex justify-center">
          <Logo :height="60" />
        </div>
        <slot />
      </div>
      <!-- Plain links: these are HTML files, not Inertia pages (see LegalPagesController). -->
      <p v-if="legal.terms || legal.privacy" class="text-center text-[12px] text-muted">
        <a v-if="legal.terms" :href="apiUrl('/terms')" class="hover:text-ink-2">Terms</a>
        <span v-if="legal.terms && legal.privacy" class="mx-2" aria-hidden="true">·</span>
        <a v-if="legal.privacy" :href="apiUrl('/privacy')" class="hover:text-ink-2">Privacy</a>
      </p>
    </div>
  </div>
  <FlashToasts />
</template>
