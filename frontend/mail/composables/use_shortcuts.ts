/**
 * Keyboard shortcuts, as in most mail apps. Keys are ignored while typing
 * in a field, and with Ctrl, ⌘ or Alt held (those belong to the system and
 * the desktop app's menus).
 */
import { onBeforeUnmount, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { store, toggleSelected } from '~/mail/lib/mailbox_store'
import { useOpen } from '~/mail/composables/use_open'

/** What Settings lists. */
export const SHORTCUTS: [string, string][] = [
  ['c', 'New message'],
  ['/', 'Search'],
  ['j / k', 'Next / previous message'],
  ['x', 'Select the open message'],
  ['r', 'Reply'],
  ['a', 'Reply all'],
  ['f', 'Forward'],
  ['e', 'Archive'],
  ['#', 'Delete'],
  ['s', 'Flag or unflag'],
  ['u', 'Mark as unread'],
  ['b', 'Snooze'],
  ['m', 'Mute or unmute the conversation'],
  ['Esc', 'Clear selection, or back to the list'],
]

function typing(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  if (!target) return false
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  )
}

/** Listens for single keys while the component is mounted. */
export function onKeys(map: Record<string, () => void>) {
  function handle(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return
    if (typing(event) && event.key !== 'Escape') return
    const action = map[event.key]
    if (!action) return
    event.preventDefault()
    action()
  }
  onMounted(() => window.addEventListener('keydown', handle))
  onBeforeUnmount(() => window.removeEventListener('keydown', handle))
}

/** The main window's list-level keys. */
export function useShortcuts(actions: {
  newMessage: () => void
  focusSearch: () => void
  checkMail: () => void
}) {
  const route = useRoute()
  const { openMessage } = useOpen()

  const openId = () => Number(route.params.id ?? route.params.draftId ?? 0)

  function step(by: number) {
    if (!store.messages.length) return
    const index = store.messages.findIndex((m) => m.id === openId())
    const next =
      index === -1
        ? store.messages[0]
        : store.messages[Math.max(0, Math.min(store.messages.length - 1, index + by))]
    // j and k move through the list in the main window, whatever Settings says.
    if (next) void openMessage(next, 'main')
  }

  onKeys({
    'c': actions.newMessage,
    '/': actions.focusSearch,
    'j': () => step(1),
    'k': () => step(-1),
    'x': () => openId() && toggleSelected(openId()),
    'Escape': () => {
      if (store.selected.length) store.selected = []
      else if ((document.activeElement as HTMLElement | null)?.blur) {
        ;(document.activeElement as HTMLElement).blur()
      }
    },
  })
}
