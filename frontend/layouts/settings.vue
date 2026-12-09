<script setup lang="ts">
import { FileText, Lock, MessageSquare, ShieldCheck } from '@lucide/vue'
import Page from '~/components/page.vue'
import NavLink from '~/components/nav_link.vue'
import { nav } from '~/styles'
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'

/**
 * Renders the settings heading, a sidebar of links and a card holding the
 * current page. Attach it with the app layout from each settings page:
 *
 * `defineOptions({ layout: [AppLayout, SettingsLayout] })`
 */

const page = usePage()
const legal = computed(() => page.props.legal)
</script>

<template>
  <Page title="Settings" description="Manage your account settings and preferences.">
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
        -->
        <NavLink route="security.show" :class="nav.sidebarItem">
          <ShieldCheck :size="16" />
          Security
        </NavLink>
        <NavLink route="messages.show" :class="nav.sidebarItem">
          <MessageSquare :size="16" />
          Messages
        </NavLink>
        <!-- Plain links: HTML files, not Inertia pages (see LegalPagesController). -->
        <a v-if="legal.terms" href="/terms" :class="nav.sidebarItem">
          <FileText :size="16" />
          Terms
        </a>
        <a v-if="legal.privacy" href="/privacy" :class="nav.sidebarItem">
          <Lock :size="16" />
          Privacy
        </a>
      </nav>
      <div class="min-w-0 rounded-card border border-line-2 bg-card p-7 max-[720px]:p-5">
        <slot />
      </div>
    </div>
  </Page>
</template>
