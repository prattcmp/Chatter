<script setup lang="ts">
/**
 * Gear icon in the top right that opens a menu with Settings and Log out.
 * The panel is hidden with v-show (not removed), so the logout form is
 * always in the page.
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { LogOut, Settings, SlidersHorizontal } from '@lucide/vue'
import { forgetSavedAppState, useAppState } from '~/lib/app_state'
import { Form } from '~/components/navigation'
import NavLink from '~/components/nav_link.vue'
import { iconButton } from '~/styles'
import { forgetThisDevice } from '~/composables/use_e2ee'
import { forgetUnlock } from '~/lib/password'
import { appLock } from '~/lib/app_lock'
import { forgetAreaData } from '~/lib/area_data'

const appState = useAppState()
const open = ref(false)
const root = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)

const items = () => [...(panel.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]

async function show(focusFirst = false) {
  open.value = true
  if (focusFirst) {
    await nextTick()
    items()[0]?.focus()
  }
}

function close(refocus = false) {
  open.value = false
  if (refocus) trigger.value?.focus()
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    show(true)
  }
}

/** Arrow keys move between items; Escape and Tab close the menu. */
function onPanelKeydown(event: KeyboardEvent) {
  const list = items()
  const index = list.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    list[(index + step + list.length) % list.length]?.focus()
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    list[event.key === 'Home' ? 0 : list.length - 1]?.focus()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    close(true)
  } else if (event.key === 'Tab') {
    close()
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (open.value && !root.value?.contains(event.target as Node)) close()
}
onMounted(() => document.addEventListener('pointerdown', onDocumentPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onDocumentPointerDown))

/**
 * Logging out also revokes this browser's encryption device and wipes its
 * local keys, so a shared computer keeps nothing readable. The first submit
 * is held back until that's done, then sent again.
 */
const logoutForm = ref<{ submit: () => void } | null>(null)
let keysForgotten = false
function beforeLogout() {
  if (keysForgotten) return true
  forgetUnlock()
  // The saved account goes too, so the app can't open as them offline.
  forgetSavedAppState()
  // Face ID only ever locks a signed-in app (see lib/app_lock.ts).
  Promise.all([appLock.turnOff(), forgetThisDevice(appState.user ?? undefined), forgetAreaData()])
    .catch(() => undefined)
    .finally(() => {
      keysForgotten = true
      logoutForm.value?.submit()
    })
  return false
}

const item =
  'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 text-left text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] hover:text-ink focus-visible:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] focus-visible:text-ink focus-visible:outline-none'
</script>

<template>
  <div ref="root" class="relative">
    <button
      ref="trigger"
      type="button"
      :class="[iconButton, open && 'border-line-2 bg-card text-ink']"
      aria-label="Account"
      aria-haspopup="menu"
      :aria-expanded="open"
      aria-controls="account-menu"
      data-testid="account-menu"
      @click="open ? close() : show()"
      @keydown="onTriggerKeydown"
    >
      <Settings :size="16" />
    </button>

    <div
      v-show="open"
      id="account-menu"
      ref="panel"
      role="menu"
      aria-label="Account"
      class="absolute top-full right-0 z-50 mt-2 w-48 origin-top-right rounded-ui border border-line bg-card p-1 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)]"
      @keydown="onPanelKeydown"
    >
      <NavLink route="security.show" role="menuitem" tabindex="-1" :class="item" @click="close()">
        <SlidersHorizontal :size="15" /> Settings
      </NavLink>
      <div class="my-1 h-px bg-line" role="separator" />
      <Form ref="logoutForm" route="session.destroy" :on-before="beforeLogout">
        <button type="submit" role="menuitem" tabindex="-1" :class="item">
          <LogOut :size="15" /> Log out
        </button>
      </Form>
    </div>
  </div>
</template>
