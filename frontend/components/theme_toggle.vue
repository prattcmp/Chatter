<script setup lang="ts">
// Theme setting: cycles System → Light → Dark. The icon and label show the
// current setting (not the next one). "System" follows the OS and clears the
// cookie; Light and Dark are saved in the app_theme cookie for a year. In the
// iOS app the native window is told too (see syncNativeTheme).
import { onBeforeUnmount, ref } from 'vue'
import { Monitor, Moon, Sun } from '@lucide/vue'
import { iconButton } from '~/styles'
import { syncNativeTheme } from '~/lib/native'

type Theme = 'system' | 'light' | 'dark'

const COOKIE = 'app_theme'
const ONE_YEAR = 60 * 60 * 24 * 365
const LABEL_MS = 3000

const ORDER: Theme[] = ['system', 'light', 'dark']
const LABELS: Record<Theme, string> = { system: 'System', light: 'Light', dark: 'Dark' }

/** What theme.js applied before the page painted. */
const applied = document.documentElement.getAttribute('data-theme')
const theme = ref<Theme>(applied === 'light' || applied === 'dark' ? applied : 'system')
const next = () => ORDER[(ORDER.indexOf(theme.value) + 1) % ORDER.length]

// The label also shows on hover and keyboard focus (CSS). After a click it
// stays for LABEL_MS, restarting with every click.
const recentlyClicked = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(hideTimer))

function cycle() {
  const value = next()
  theme.value = value
  document.documentElement.setAttribute('data-theme', value)
  document.cookie =
    value === 'system'
      ? `${COOKIE}=; path=/; max-age=0; samesite=lax`
      : `${COOKIE}=${value}; path=/; max-age=${ONE_YEAR}; samesite=lax`
  // The iOS app's origin keeps no cookies: theme.js reads this there.
  try {
    if (value === 'system') localStorage.removeItem(COOKIE)
    else localStorage.setItem(COOKIE, value)
  } catch {
    // Storage unavailable: the cookie still works on the website.
  }
  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute('content', value === 'system' ? 'light dark' : value)
  // In the iOS app, the window around the page follows too.
  syncNativeTheme(value)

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
        'pointer-events-none absolute top-1/2 right-full mr-2 -translate-y-1/2 text-[12.5px] whitespace-nowrap text-muted',
        'transition-[opacity,translate] duration-300 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none',
        'peer-hover:translate-x-0 peer-hover:opacity-100 peer-focus-visible:translate-x-0 peer-focus-visible:opacity-100',
        recentlyClicked ? 'translate-x-0 opacity-100' : 'translate-x-1 opacity-0',
      ]"
    >
      {{ LABELS[theme] }} theme
    </span>
  </span>
</template>
