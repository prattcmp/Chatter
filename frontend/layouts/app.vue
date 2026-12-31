<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, watch } from 'vue'
import { useAppState } from '~/lib/app_state'
import { areas } from '~/lib/areas'
import { bundled } from '~/lib/http'
import { clearIconBadge } from '~/lib/native'
import Logo from '~/components/logo.vue'
import AreaTabs from '~/components/area_tabs.vue'
import FlashToasts from '~/components/flash_toasts.vue'
import ThemeToggle from '~/components/theme_toggle.vue'
import TextSizeControl from '~/components/text_size_control.vue'
import AccountMenu from '~/components/account_menu.vue'

const appState = useAppState()

/** Signed in, with more than one area to switch between. */
const showTabs = computed(() => !!appState.user && areas.length > 1)

/** An alarm for an event shows over whichever tab is open. */
const AlarmScreen = defineAsyncComponent(() => import('~/calendar/components/alarm_screen.vue'))

// Alarms ring, and the calendar stays in step, on every tab. Signed out, the
// phone app opens it too: to take back alarms set before.
watch(
  () => appState.user?.id,
  (id) => {
    if (id || bundled)
      void import('~/calendar/lib/start').then(({ startCalendar }) => startCalendar())
  },
  { immediate: true }
)

// New mail shows on the Email tab whichever tab is open. Its code comes after the page.
watch(
  () => appState.user?.id,
  (id) => {
    if (id) void import('~/mail/lib/watch_mail').then(({ watchMail }) => watchMail())
    // Signed out from elsewhere: the phone drops the mail it kept ready, and the number on its icon.
    else if (bundled && appState.loaded && !appState.offline) {
      clearIconBadge()
      void import('~/mail/lib/ready_mail').then(({ forgetReadyMail }) => forgetReadyMail())
    }
  },
  { immediate: true }
)

/** Pages leave room for the tabs at the bottom of a phone (css/app.css). */
watch(showTabs, (shown) => document.documentElement.toggleAttribute('data-tabs', shown), {
  immediate: true,
})
onBeforeUnmount(() => document.documentElement.removeAttribute('data-tabs'))
</script>

<template>
  <!-- 60px tall below the status bar (the iOS app draws under it). -->
  <header
    class="flex h-[calc(60px+env(safe-area-inset-top))] border-b border-line bg-card pt-[env(safe-area-inset-top)] print:hidden"
  >
    <div class="flex w-full items-center justify-between gap-6 px-[30px]">
      <!-- The logo goes to the chats, the tabs between areas, the gear to settings. -->
      <div class="flex h-full items-center gap-8">
        <Logo :height="28" />
        <AreaTabs v-if="showTabs" place="top" />
      </div>
      <div class="flex items-center gap-2.5">
        <ThemeToggle />
        <TextSizeControl />
        <!--
          Settings (account security) and logout only exist with auth enabled;
          otherwise there is just the default user.
        -->
        <AccountMenu v-if="appState.authEnabled" />
      </div>
    </div>
  </header>

  <div
    class="flex min-h-[calc(100vh-60px-env(safe-area-inset-top)-var(--banner-space))] bg-paper print:min-h-0 print:bg-transparent"
  >
    <slot />
  </div>
  <AreaTabs v-if="showTabs" place="bottom" />
  <AlarmScreen v-if="appState.user" />
  <FlashToasts />
</template>
