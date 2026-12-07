<script setup lang="ts">
import { usePage } from '@inertiajs/vue3'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import AccountMenu from '~/components/account_menu.vue'

const page = usePage()
</script>

<template>
  <!-- 60px tall below the status bar (the iOS app draws under it). -->
  <header
    class="flex h-[calc(60px+env(safe-area-inset-top))] border-b border-line bg-card pt-[env(safe-area-inset-top)]"
  >
    <div class="flex w-full items-center justify-between px-[30px]">
      <!-- The app's only navigation: the logo goes to chats, the gear to settings. -->
      <Logo :height="28" route="chats" />
      <div class="flex items-center gap-2.5">
        <ThemeToggle />
        <!--
          Settings (account security) and logout only exist with auth enabled;
          otherwise there is just the default user.
        -->
        <AccountMenu v-if="page.props.authEnabled" />
      </div>
    </div>
  </header>

  <div class="flex min-h-[calc(100vh-60px-env(safe-area-inset-top))] bg-paper">
    <slot />
  </div>
  <FlashToasts />
</template>
