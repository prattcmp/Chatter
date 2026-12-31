<script setup lang="ts">
import { useAppState } from '~/lib/app_state'
import { Link } from '~/components/navigation'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import TextSizeControl from '~/components/text_size_control.vue'
import { button } from '~/styles'

const appState = useAppState()
</script>

<template>
  <header
    class="absolute inset-x-0 top-[var(--banner-space)] z-10 pt-[calc(22px+env(safe-area-inset-top))] pb-[22px]"
  >
    <div class="mx-auto flex w-full max-w-[1100px] items-center justify-between px-[30px]">
      <Logo :height="28" />
      <div class="flex items-center gap-2.5">
        <ThemeToggle />
        <TextSizeControl />
        <!-- Error pages show to guests too. -->
        <Link v-if="appState.user" route="chats" :class="button({ size: 'sm' })"> Open chats </Link>
        <Link
          v-else-if="appState.authEnabled"
          route="auth_entry.create"
          :class="button({ size: 'sm' })"
          >Get started</Link
        >
      </div>
    </div>
  </header>
  <slot />
  <FlashToasts />
</template>
