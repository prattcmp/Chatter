<script setup lang="ts">
/** The year: twelve small months. A day opens that day; a month's name opens the month. */
import { computed } from 'vue'
import type { DateTime } from 'luxon'
import MiniMonth from '~/calendar/components/mini_month.vue'

const props = defineProps<{ date: DateTime }>()
const emit = defineEmits<{ openDay: [day: DateTime]; openMonth: [month: DateTime] }>()

const months = computed(() =>
  Array.from({ length: 12 }, (_, i) => props.date.startOf('year').plus({ months: i }))
)
</script>

<template>
  <div class="scroll-quiet min-h-0 flex-1 overflow-y-auto bg-card" data-testid="year-view">
    <div
      class="mx-auto grid max-w-[1200px] grid-cols-4 gap-x-8 gap-y-6 px-6 py-6 max-[1100px]:grid-cols-3 max-[760px]:grid-cols-2 max-[760px]:gap-x-4 max-[760px]:px-3 max-[760px]:pb-24"
    >
      <MiniMonth
        v-for="month in months"
        :key="month.month"
        :selected="date"
        :month="month"
        @pick="emit('openDay', $event)"
        @pick-month="emit('openMonth', $event)"
      />
    </div>
  </div>
</template>
