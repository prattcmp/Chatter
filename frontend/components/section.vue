<script setup lang="ts">
/**
 * A group of content within a page, such as a group of form fields, with
 * an optional title and description. Stack several sections and they are
 * separated by a divider.
 */
defineProps<{ title?: string; description?: string }>()
</script>

<template>
  <!-- Consecutive sections are separated by a divider. -->
  <section class="[section+&]:mt-6 [section+&]:border-t [section+&]:border-line [section+&]:pt-6">
    <header v-if="title || description">
      <h2 v-if="title" class="text-[15px] font-[560] tracking-[-0.01em]">{{ title }}</h2>
      <p v-if="description" class="mt-0.5 text-[13.5px] text-pretty text-muted">
        {{ description }}
      </p>
    </header>
    <div class="flex flex-col gap-5 [header+&]:mt-[18px]">
      <slot />
    </div>
  </section>
</template>
