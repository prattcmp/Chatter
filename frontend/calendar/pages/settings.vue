<script setup lang="ts">
/** Settings → Calendar: your calendars, how the calendar works, and alarms. */
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import AppLayout from '~/layouts/app.vue'
import SettingsLayout from '~/layouts/settings.vue'
import Dialogs from '~/calendar/components/dialogs.vue'
import Invitations from '~/calendar/components/invitations.vue'
import CalendarsSection from '~/calendar/components/settings/calendars_section.vue'
import GeneralSection from '~/calendar/components/settings/general_section.vue'
import AlarmsSection from '~/calendar/components/settings/alarms_section.vue'

defineOptions({ layout: [AppLayout, SettingsLayout] })

const route = useRoute()
const TABS = [
  { key: 'calendars', label: 'Calendars', to: '/settings/calendar' },
  { key: 'general', label: 'General', to: '/settings/calendar/general' },
  { key: 'alarms', label: 'Alarms', to: '/settings/calendar/alarms' },
]
const tab = computed(() => String(route.params.tab || 'calendars'))
</script>

<template>
  <div class="flex flex-col gap-5">
    <h2 class="text-px-17 font-semibold tracking-[-0.01em]">Calendar</h2>
    <nav
      class="-mb-1 flex gap-1 overflow-x-auto [scrollbar-width:none]"
      aria-label="Settings sections"
    >
      <RouterLink
        v-for="t in TABS"
        :key="t.key"
        :to="t.to"
        replace
        :class="[
          'rounded-ui px-3 py-1.5 text-px-13.5 font-medium whitespace-nowrap',
          tab === t.key
            ? 'bg-card text-ink shadow-[0_0_0_1px_var(--line)]'
            : 'text-muted hover:text-ink',
        ]"
        :data-testid="`calendar-settings-${t.key}`"
        >{{ t.label }}</RouterLink
      >
    </nav>
    <GeneralSection v-if="tab === 'general'" />
    <AlarmsSection v-else-if="tab === 'alarms'" />
    <template v-else>
      <Invitations class="!px-0 !pt-0" />
      <CalendarsSection />
    </template>
    <Dialogs />
  </div>
</template>
