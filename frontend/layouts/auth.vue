<script setup lang="ts">
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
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
    </div>
  </div>
  <FlashToasts />
</template>
