<script setup lang="ts">
/**
 * The tabs between the app's areas: in the header on a computer (`top`), or
 * along the bottom of a phone (`bottom`). layouts/app.vue shows one or the
 * other, by width.
 */
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { areaAt, badgeLabel } from '@shared/areas'
import { areas, badgeOf, placeOf, reselect, type Area } from '~/lib/areas'
import { nav } from '~/styles'

const props = defineProps<{ place: 'top' | 'bottom' }>()

const route = useRoute()
const current = computed(() => areaAt(areas, route.path)?.id)

/** Picking the tab you're on: up to the area (see onReselect). */
function onClick(event: MouseEvent, area: Area) {
  if (area.id !== current.value || event.metaKey || event.ctrlKey || event.shiftKey) return
  event.preventDefault()
  reselect(area)
}
</script>

<template>
  <nav :class="props.place === 'top' ? nav.topTabs : nav.bottomTabs" aria-label="Main">
    <RouterLink
      v-for="area in areas"
      :key="area.id"
      :to="placeOf(area)"
      :class="props.place === 'top' ? nav.tab : nav.bottomTab"
      :aria-current="area.id === current ? 'page' : undefined"
      :data-testid="`tab-${area.id}`"
      @click.capture="onClick($event, area)"
    >
      <span class="relative">
        <component
          :is="area.icon"
          :size="props.place === 'top' ? 17 : 22"
          :stroke-width="area.id === current ? 2.1 : 1.8"
          aria-hidden="true"
        />
        <span
          v-if="props.place === 'bottom' && badgeLabel(badgeOf(area))"
          :class="[nav.badge, 'absolute -top-1.5 left-[calc(100%-8px)]']"
          aria-hidden="true"
          >{{ badgeLabel(badgeOf(area)) }}</span
        >
      </span>
      {{ area.label }}
      <span
        v-if="props.place === 'top' && badgeLabel(badgeOf(area))"
        :class="nav.badge"
        aria-hidden="true"
        >{{ badgeLabel(badgeOf(area)) }}</span
      >
      <span v-if="badgeOf(area)" class="sr-only">({{ badgeOf(area) }} unread)</span>
    </RouterLink>
  </nav>
</template>
