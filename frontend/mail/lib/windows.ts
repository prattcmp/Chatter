/**
 * Messages open in one of two places, for reading, writing and editing alike:
 *
 * - the main window: in the pane beside the message list
 *   (/mail/:folder/:id, /mail/:folder/compose/:draftId);
 * - a window of its own (/mail/window/…),
 *   with nothing but the message.
 *
 * Settings → "Open messages in" picks the default; every message also has a
 * button to move it to the other place, and double-clicking a message in the
 * list always opens its own window. Because what's being written is saved
 * as a draft as you type, a message moves between the two without losing
 * a word: the other place just opens the same draft.
 *
 * The phone apps (and phone-sized browsers) have one window, so there
 * everything opens in place and the choice isn't offered.
 */
import { ref } from 'vue'
import type { Router } from 'vue-router'
import { desktop } from '~/lib/desktop'
import { canOpenWindows } from '~/mail/lib/platform'

export type OpenIn = 'main' | 'window'

const KEY = 'chatter.mail.openIn'

function saved(): OpenIn {
  try {
    return localStorage.getItem(KEY) === 'window' ? 'window' : 'main'
  } catch {
    return 'main'
  }
}

/** Where messages open by default on this device. */
export const openIn = ref<OpenIn>(saved())

export function setOpenIn(value: OpenIn) {
  openIn.value = value
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // Not remembered; fine.
  }
}

/** The default, as this device can follow it. */
export function prefersSeparateWindow() {
  return openIn.value === 'window' && canOpenWindows()
}

export const windowPaths = {
  message: (id: number) => `/mail/window/messages/${id}`,
  compose: (draftId?: number | null) =>
    draftId ? `/mail/window/compose/${draftId}` : '/mail/window/compose',
}

export const mainPaths = {
  message: (folder: string, id: number) => `/mail/${folder}/${id}`,
  /** Without a folder, beside the one that's open in the main window (see routes.ts). */
  compose: (draftId?: number | null, folder?: string) =>
    ['/mail', folder, 'compose', draftId].filter(Boolean).join('/'),
}

/** Separate windows are named by what they show, so opening it again brings it forward. */
export const windowKeys = {
  message: (id: number) => `message-${id}`,
  compose: (draftId?: number | null) => (draftId ? `draft-${draftId}` : `new-${Date.now()}`),
}

/**
 * Opens `path` in a window of its own. Returns false when it couldn't (a
 * phone, or a browser that blocked the window), for the caller to open it
 * in place instead.
 */
export async function openSeparateWindow(path: string, key: string) {
  if (!canOpenWindows()) return false
  if (desktop) {
    await desktop.openWindow(path, { key })
    return true
  }
  const width = Math.min(860, window.screen.availWidth - 40)
  const height = Math.min(800, window.screen.availHeight - 40)
  const opened = window.open(
    path,
    `chatter-mail-${key}`,
    `popup=yes,width=${width},height=${height}`
  )
  if (!opened) return false
  opened.focus()
  return true
}

/**
 * From a separate window: shows `path` in the main window instead, then
 * closes this one. With no main window to go to (it was closed), this
 * window becomes the main window.
 */
export async function moveToMainWindow(path: string) {
  if (desktop) {
    await desktop.openInMain(path)
    window.close()
    return
  }
  const main = window.opener as Window | null
  if (main && !main.closed) {
    try {
      main.postMessage({ type: 'chatter:open', path }, location.origin)
      main.focus()
      window.close()
      return
    } catch {
      // The opener is gone or elsewhere: fall through.
    }
  }
  location.assign(path)
}

/** In the main window: show what a separate window asks for. Returns how to stop. */
export function listenForMainWindowRequests(router: Router) {
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== location.origin) return
    const data = event.data
    if (
      data?.type === 'chatter:open' &&
      typeof data.path === 'string' &&
      /^\/(mail|settings\/email)\//.test(data.path)
    ) {
      void router.push(data.path)
    }
  }
  window.addEventListener('message', onMessage)
  return () => window.removeEventListener('message', onMessage)
}

/*
 * Mail changed in one window (sent, saved, moved, deleted): every other
 * window of this app refreshes its lists and counts.
 */
type Change = {
  type: 'changed'
  draftId?: number
  closedDraft?: boolean
  /** Sent with this many seconds to undo it: lists look again once it should have gone. */
  sendingIn?: number
}

const channel =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('chatter-mail')
const listeners = new Set<(change: Change) => void>()
channel?.addEventListener('message', (event) => {
  for (const listener of listeners) listener(event.data as Change)
})

export function announceChange(change: Omit<Change, 'type'> = {}) {
  channel?.postMessage({ type: 'changed', ...change })
}

export function onMailChanged(listener: (change: Change) => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
