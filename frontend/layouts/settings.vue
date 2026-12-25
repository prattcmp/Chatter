<script setup lang="ts">
import { CalendarDays, CloudOff, Mail, MessageSquare, Palette, ShieldCheck } from '@lucide/vue'
import Page from '~/components/page.vue'
import NavLink from '~/components/nav_link.vue'
import { pageFromCache } from '~/router'
import { nav } from '~/styles'
import { useAppState } from '~/lib/app_state'

const appState = useAppState()

/**
 * Renders the settings heading, a sidebar of links and a card holding the
 * current page. Attach it with the app layout from each settings page:
 *
 * `defineOptions({ layout: [AppLayout, SettingsLayout] })`
 */
</script>

<template>
  <Page title="Settings" description="Manage your account settings and preferences.">
    <p
      v-if="pageFromCache"
      class="mb-4 flex items-start gap-2 rounded-card border border-line px-4 py-3 text-px-13.5 text-pretty text-muted"
      role="status"
      data-testid="settings-offline"
    >
      <CloudOff :size="16" class="mt-0.5 shrink-0" />
      <span>
        You're offline. This is how your settings looked last time, and changes to your account need
        a connection. Settings kept on this device still work.
      </span>
    </p>
    <div
      class="grid grid-cols-[240px_minmax(0,1fr)] items-start gap-6 max-[720px]:grid-cols-[minmax(0,1fr)] max-[720px]:gap-4"
    >
      <nav
        class="flex flex-col gap-0.5 rounded-card border border-line-2 bg-card p-2 max-[720px]:flex-row max-[720px]:overflow-x-auto"
        aria-label="Settings"
      >
        <!--
          The pages of the settings area. Register a route for each page and
          add a NavLink for it here. It marks itself active on the current page.
          Without sign-in (AUTH_ENABLED=false) there's no account to have settings for.
        -->
        <NavLink v-if="appState.authEnabled" route="security.show" :class="nav.sidebarItem">
          <ShieldCheck :size="16" />
          Security
        </NavLink>
        <NavLink v-if="appState.authEnabled" route="messages.show" :class="nav.sidebarItem">
          <MessageSquare :size="16" />
          Messages
        </NavLink>
        <NavLink route="mail.settings" :class="nav.sidebarItem">
          <Mail :size="16" />
          Email
        </NavLink>
        <NavLink route="calendar.settings" :class="nav.sidebarItem">
          <CalendarDays :size="16" />
          Calendar
        </NavLink>
        <NavLink v-if="appState.authEnabled" route="appearance.show" :class="nav.sidebarItem">
          <Palette :size="16" />
          Appearance
        </NavLink>
      </nav>
      <div class="min-w-0 rounded-card border border-line-2 bg-card p-7 max-[720px]:p-5">
        <slot />
      </div>
    </div>
  </Page>
</template>
