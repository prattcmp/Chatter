<script setup lang="ts">
/**
 * At the very top of the desktop app's main window, above the header, when a
 * newer version can be downloaded (lib/update.ts). Pages fill the window's
 * height, so they leave out what this takes up: --banner-space (css/app.css).
 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { ArrowDownToLine, X } from '@lucide/vue'
import { closeUpdate, shownUpdate } from '~/lib/update'
import { button, iconButton } from '~/styles'

const banner = ref<HTMLElement | null>(null)
const root = document.documentElement.style

// Its height changes with the window's width and the text size.
const sizes = new ResizeObserver(() => {
  if (!banner.value) return
  root.setProperty('--banner-space', `${banner.value.getBoundingClientRect().height}px`)
})
watch(
  banner,
  (element) => {
    sizes.disconnect()
    if (element) sizes.observe(element)
    else root.removeProperty('--banner-space')
  },
  { flush: 'post' }
)
onBeforeUnmount(() => {
  sizes.disconnect()
  root.removeProperty('--banner-space')
})
</script>

<template>
  <div
    v-if="shownUpdate"
    ref="banner"
    class="flex items-center gap-3 border-b border-line bg-[color-mix(in_oklab,var(--brand)_12%,var(--card))] py-1.5 pr-3 pl-4 print:hidden"
    role="status"
    data-testid="update-banner"
  >
    <!-- Where the text and the button don't both fit, the button goes below it. -->
    <div class="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-3">
      <p class="min-w-0 text-px-13.5 text-pretty">
        Chatter {{ shownUpdate.version }} is available.
      </p>
      <!-- The desktop app opens other sites' links in the browser (desktop/src/main.ts). -->
      <a
        :href="shownUpdate.url"
        target="_blank"
        rel="noopener noreferrer"
        :class="button({ variant: 'ghost', size: 'sm' })"
      >
        <ArrowDownToLine :size="15" aria-hidden="true" />
        Download
      </a>
    </div>
    <button type="button" :class="[iconButton, 'shrink-0']" aria-label="Close" @click="closeUpdate">
      <X :size="15" />
    </button>
  </div>
</template>
