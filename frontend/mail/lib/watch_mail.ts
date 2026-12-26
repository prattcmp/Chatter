/**
 * New mail while the app is open, whichever tab you're on: checks your mail
 * accounts every few minutes, and keeps the unread count on the Email tab.
 * On the iPhone, mail that came while the app was closed shows first
 * (lib/ready_mail.ts).
 */
import { watch } from 'vue'
import { setBadge } from '~/lib/areas'
import { appState as app } from '~/lib/app_state'
import { appState, ensureAppState, refreshAppState } from '~/mail/lib/app_state'
import { folderState } from '~/mail/lib/folders_store'
import { labelState } from '~/mail/lib/labels_store'
import {
  checkMail,
  loadCounts,
  onInboxLoaded,
  refreshQuietly,
  resetStore,
  showReadyMail,
  store,
} from '~/mail/lib/mailbox_store'
import { noticeInbox } from '~/mail/lib/notifications'
import { fetchesMailWhileClosed, keepMailReady } from '~/mail/lib/ready_mail'
import { listenForMainWindowRequests } from '~/mail/lib/windows'
import { router } from '~/router'

const CHECK_EVERY_MS = 3 * 60_000

let timer: ReturnType<typeof setInterval> | undefined
let checkedAt = 0

async function check() {
  if (!app.user || document.visibilityState === 'hidden') return
  checkedAt = Date.now()
  await showReadyMail()
  await ensureAppState()
  if (!appState.mail) return
  void keepMailReady(appState.mail.canFetch)
  if (!appState.mail.accounts.length) return
  // Quiet: only the button in the Email tab says when a check fails.
  if (appState.mail.canFetch) await checkMail({ quiet: true })
  else await loadCounts()
}

/** Back in the iPhone app, which slept meanwhile: what came shows at once, on any tab. */
function onReturn() {
  if (document.visibilityState === 'hidden') return
  if (Date.now() - checkedAt >= CHECK_EVERY_MS) void check()
  else void showReadyMail()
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
  if (fetchesMailWhileClosed) document.addEventListener('visibilitychange', onReturn)
  void check()
}

watch(
  () => store.counts?.inbox?.unread ?? 0,
  (unread) => setBadge('email', unread),
  { immediate: true }
)

/** While older mail comes in (newest first, in batches), the list fills as it lands. */
const BACKFILL_REFRESH_MS = 10_000
let backfillTimer: ReturnType<typeof setInterval> | undefined
watch(
  () => Boolean(appState.mail?.accounts.some((account) => account.backfilling)),
  (coming) => {
    if (backfillTimer) clearInterval(backfillTimer)
    backfillTimer = undefined
    if (coming) {
      backfillTimer = setInterval(async () => {
        if (document.visibilityState === 'hidden') return
        await refreshAppState().catch(() => undefined)
        await refreshQuietly()
      }, BACKFILL_REFRESH_MS)
    } else {
      // The last batch landed.
      void refreshQuietly()
    }
  }
)

// Whoever signs in next starts with nothing of this account's on screen.
watch(
  () => app.user?.id,
  (id) => {
    Object.assign(folderState, { list: [], loaded: false })
    Object.assign(labelState, { list: [], loaded: false })
    resetStore()
    if (id) void check()
  }
)
