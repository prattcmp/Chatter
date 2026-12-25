/**
 * New mail while the app is open, whichever tab you're on: checks your mail
 * accounts every few minutes, and keeps the unread count on the Email tab.
 */
import { watch } from 'vue'
import { setBadge } from '~/lib/areas'
import { appState as app } from '~/lib/app_state'
import { appState, ensureAppState } from '~/mail/lib/app_state'
import { folderState } from '~/mail/lib/folders_store'
import { labelState } from '~/mail/lib/labels_store'
import { checkMail, loadCounts, onInboxLoaded, store } from '~/mail/lib/mailbox_store'
import { noticeInbox } from '~/mail/lib/notifications'
import { listenForMainWindowRequests } from '~/mail/lib/windows'
import { router } from '~/router'

const CHECK_EVERY_MS = 3 * 60_000

let timer: ReturnType<typeof setInterval> | undefined

async function check() {
  if (!app.user || document.visibilityState === 'hidden') return
  await ensureAppState()
  if (!appState.mail?.accounts.length) return
  // Quiet: only the button in the Email tab says when a check fails.
  if (appState.mail.canFetch) await checkMail({ quiet: true })
  else await loadCounts()
}

/** Starts once, when the first signed-in page shows. */
export function watchMail() {
  if (timer) return
  // "Open in the main window", from a message in a window of its own.
  listenForMainWindowRequests(router)
  // A notification for each new message, if they're on for this device.
  onInboxLoaded((messages) =>
    noticeInbox(messages, (message) => void router.push(`/mail/inbox/${message.id}`))
  )
  timer = setInterval(() => void check(), CHECK_EVERY_MS)
  void check()
}

watch(
  () => store.counts?.inbox?.unread ?? 0,
  (unread) => setBadge('email', unread),
  { immediate: true }
)

// Whoever signs in next starts with nothing of this account's on screen.
watch(
  () => app.user?.id,
  (id) => {
    Object.assign(folderState, { list: [], loaded: false })
    Object.assign(labelState, { list: [], loaded: false })
    Object.assign(store, { counts: null, messages: [], selected: [], page: 1, hasMore: false })
    if (id) void check()
  }
)
