<script setup lang="ts">
// Theme setting: cycles System → Light → Dark. The icon and label show the
// current setting (not the next one). Settings → Appearance changes the same
// setting; how it's kept is in ~/lib/theme.
import { onBeforeUnmount, ref } from 'vue'
import { Monitor, Moon, Sun } from '@lucide/vue'
import { iconButton } from '~/styles'
import { THEMES, THEME_LABELS as LABELS, setTheme, theme } from '~/lib/theme'

const LABEL_MS = 3000

const next = () => THEMES[(THEMES.indexOf(theme.value) + 1) % THEMES.length]

// The label also shows on hover and keyboard focus (CSS). After a click it
// stays for LABEL_MS, restarting with every click.
const recentlyClicked = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(hideTimer))

function cycle() {
  setTheme(next())
  recentlyClicked.value = true
  clearTimeout(hideTimer)
  hideTimer = setTimeout(() => (recentlyClicked.value = false), LABEL_MS)
}

// The icons cross-fade in place; only the one for the current setting is shown.
const icon = (visible: boolean) =>
  [
    'transition-[opacity,scale,filter] duration-300 ease-[cubic-bezier(0.2,0,0,1)]',
    visible ? 'scale-100 opacity-100 blur-none' : 'scale-25 opacity-0 blur-[4px]',
  ].join(' ')
</script>

<template>
  <span class="relative inline-flex">
    <button
      type="button"
      :class="['peer', iconButton]"
      :aria-label="`Theme: ${LABELS[theme]}. Switch to ${LABELS[next()]}.`"
      data-testid="theme-toggle"
      @click="cycle"
    >
      <Monitor :size="16" :class="icon(theme === 'system')" />
      <Sun :size="16" :class="icon(theme === 'light')" />
      <Moon :size="16" :class="icon(theme === 'dark')" />
    </button>

    <!--
      After the button in the DOM so `peer-*` can see its hover/focus, but
      placed to its left. Absolute, so showing it never shifts the header.
      aria-hidden: the button's aria-label already says the same thing.
    -->
    <span
      aria-hidden="true"
      :class="[
        'pointer-events-none absolute top-1/2 right-full mr-2 -translate-y-1/2 text-px-12.5 whitespace-nowrap text-muted',
        'transition-[opacity,translate] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none',
        'peer-hover:translate-x-0 peer-hover:opacity-100 peer-focus-visible:translate-x-0 peer-focus-visible:opacity-100',
        recentlyClicked ? 'translate-x-0 opacity-100' : 'translate-x-1 opacity-0',
      ]"
    >
      {{ LABELS[theme] }} theme
    </span>
  </span>
</template>
