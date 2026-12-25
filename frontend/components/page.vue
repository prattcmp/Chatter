<script setup lang="ts">
/**
 * The frame for an app page: sets the document title and renders the page
 * heading, an optional description and optional actions (buttons, links)
 * passed through the `actions` slot. Pass `hide-title` to only set the
 * document title.
 */
import { useTitle } from '~/composables/use_title'

const props = withDefaults(
  defineProps<{ title: string; hideTitle?: boolean; description?: string }>(),
  { hideTitle: false, description: undefined }
)
useTitle(() => props.title)
</script>

<template>
  <div
    class="mx-auto flex w-full max-w-[1080px] flex-col px-[30px] pt-10 pb-16 max-[720px]:px-4 max-[720px]:pt-7 max-[720px]:pb-[calc(3rem+var(--tabs-space))]"
  >
    <header
      v-if="!hideTitle || description || $slots.actions"
      class="mb-7 flex flex-wrap items-end justify-between gap-x-6 gap-y-4"
    >
      <div>
        <h1 v-if="!hideTitle" class="text-2xl leading-tight font-semibold tracking-[-0.02em]">
          {{ title }}
        </h1>
        <p v-if="description" class="mt-1 text-px-14.5 text-pretty text-muted">
          {{ description }}
        </p>
      </div>
      <div v-if="$slots.actions" class="flex gap-2.5">
        <slot name="actions" />
      </div>
    </header>
    <slot />
  </div>
</template>
