<script setup lang="ts">
/** What swiping a message in the list does on this device (lib/swipe.ts). */
import { SWIPE_ACTIONS, setSwipeAction, swipeActions, type SwipeAction } from '~/mail/lib/swipe'

const section = 'rounded-card border border-line bg-card p-6'
const select =
  'h-8 cursor-pointer rounded-ui border border-line-2 bg-field px-2 text-px-13.5 text-ink focus:border-brand focus:outline-none'
</script>

<template>
  <section :class="section" data-testid="swipe-setting">
    <h2 class="font-semibold">Swipe actions</h2>
    <p class="mt-1 text-px-13.5 text-muted">
      Swipe a message in the list with your finger to change it, on this device.
    </p>
    <div class="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-3 text-px-13.5">
      <label for="swipe-left">Swipe left</label>
      <select
        id="swipe-left"
        :value="swipeActions.left"
        :class="select"
        data-testid="swipe-left"
        @change="setSwipeAction('left', ($event.target as HTMLSelectElement).value as SwipeAction)"
      >
        <option v-for="a in SWIPE_ACTIONS" :key="a.value" :value="a.value">{{ a.label }}</option>
      </select>
      <label for="swipe-right">Swipe right</label>
      <select
        id="swipe-right"
        :value="swipeActions.right"
        :class="select"
        data-testid="swipe-right"
        @change="setSwipeAction('right', ($event.target as HTMLSelectElement).value as SwipeAction)"
      >
        <option v-for="a in SWIPE_ACTIONS" :key="a.value" :value="a.value">{{ a.label }}</option>
      </select>
    </div>
  </section>
</template>
