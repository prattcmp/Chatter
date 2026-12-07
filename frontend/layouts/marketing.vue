<script setup lang="ts">
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import Logo from '~/components/logo.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import { button } from '~/styles'

const page = usePage()
</script>

<template>
  <header class="absolute inset-x-0 top-0 z-10 pt-[calc(22px+env(safe-area-inset-top))] pb-[22px]">
    <div class="mx-auto flex w-full max-w-[1100px] items-center justify-between px-[30px]">
      <Logo :height="28" />
      <div class="flex items-center gap-2.5">
        <ThemeToggle />
        <!--
          Guests are redirected to /start, so "Get started" is a fallback. With auth
          disabled the default user is always signed in, so it never shows.
        -->
        <Link v-if="page.props.user" route="chats" :class="button({ size: 'sm' })">
          Open chats
        </Link>
        <Link
          v-else-if="page.props.authEnabled"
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
