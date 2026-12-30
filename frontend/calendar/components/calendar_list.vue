<script setup lang="ts">
/** The calendars, each with a box to show or hide its events. */
import { RouterLink } from 'vue-router'
import { Plus } from '@lucide/vue'
import { calendars, updateCalendar } from '~/calendar/lib/store'
</script>

<template>
  <section aria-labelledby="calendars-heading">
    <div class="mb-1 flex items-center justify-between pl-1.5">
      <h2 id="calendars-heading" class="text-px-13.5 font-semibold">Calendars</h2>
      <RouterLink
        :to="{ path: '/settings/calendar' }"
        class="inline-grid size-7 place-items-center rounded-ui text-muted hover:bg-paper hover:text-ink"
        aria-label="Add or edit calendars"
        title="Add or edit calendars"
      >
        <Plus :size="15" />
      </RouterLink>
    </div>
    <ul class="flex flex-col">
      <li v-for="calendar in calendars" :key="calendar.id">
        <label
          class="flex h-10 cursor-pointer items-center gap-2.5 rounded-ui px-1.5 text-sm text-ink-2 hover:bg-paper hover:text-ink compact:h-9"
        >
          <input
            type="checkbox"
            class="peer sr-only"
            :checked="calendar.isVisible"
            :data-testid="`calendar-toggle-${calendar.name}`"
            @change="
              updateCalendar(calendar.id, {
                isVisible: ($event.target as HTMLInputElement).checked,
              })
            "
          />
          <span
            class="grid size-4 shrink-0 place-items-center rounded-[4px] border-[1.5px] transition-colors peer-focus-visible:shadow-[0_0_0_3px_var(--ring)]"
            :style="{
              borderColor: calendar.color,
              backgroundColor: calendar.isVisible ? calendar.color : 'transparent',
            }"
            aria-hidden="true"
          >
            <svg v-if="calendar.isVisible" viewBox="0 0 12 12" class="size-3 text-white">
              <path
                d="M2.5 6.2 5 8.5 9.5 3.5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </span>
          <span class="truncate">{{ calendar.name }}</span>
        </label>
      </li>
    </ul>
  </section>
</template>
