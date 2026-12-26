/**
 * New mail while the app is open, whichever tab you're on: checks your mail
 * accounts every few minutes, and keeps the unread count on the Email tab.
 * On the iPhone, mail that came while the app was closed shows first
 * (lib/ready_mail.ts).
 */
import { watch } from 'vue'
import { setBadge } from '~/lib/areas'
import { appState as app } from '~/lib/app_state'
import { sortWaiting } from '~/mail/lib/ai_here'
import { appState, ensureAppState, listWith, refreshAppState } from '~/mail/lib/app_state'
import { deviceMailboxes, mailLock } from '~/mail/lib/encryption_state'
import { folderState } from '~/mail/lib/folders_store'
import { labelState } from '~/mail/lib/labels_store'
import { mail } from '~/mail/lib/mail'
import {
  checkMail,
  loadCounts,
  onMailChecked,
  refreshQuietly,
  resetStore,
  showReadyMail,
  store,
} from '~/mail/lib/mailbox_store'
import { forgetSeen, noticeNew, notificationsOn } from '~/mail/lib/notifications'
import { fetchesMailWhileClosed, keepMailReady } from '~/mail/lib/ready_mail'
import { listenForMainWindowRequests } from '~/mail/lib/windows'
import { router } from '~/router'

const CHECK_EVERY_MS = 3 * 60_000

/** Mail written on another device that this one may have to send. */
const OUTBOX_EVERY_MS = 60_000

/** Mail another device brought in, which waits for this computer's AI. */
const AI_EVERY_MS = 60_000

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
  else await Promise.all([loadCounts(), lookForNew()])
}

/** A notification for each new message, in the mailboxes that notify, if they're on for this device. */
async function lookForNew() {
  const account = app.user?.id
  // Not until this device can say what's in it.
  if (!['off', 'ready'].includes(mailLock.value)) return
  if (!notificationsOn.value || !account || !appState.mail?.accounts.length) return
  // Not reached: the next check asks again.
  const newest = await mail.list('inbox', { notify: true }).catch(() => null)
  if (!newest || app.user?.id !== account) return
  noticeNew(
    newest.messages,
    (message) => void router.push(`/mail/${listWith(message)}/${message.id}`)
  )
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
  // After each check, not each folder opened: opening one fetches nothing new.
  onMailChecked(() => void lookForNew())
  onMailChecked(() => void askAboutMail())
  timer = setInterval(() => void check(), CHECK_EVERY_MS)
  if (fetchesMailWhileClosed) document.addEventListener('visibilitychange', onReturn)
  // Also while the window is hidden: that's when a computer sends what waits.
  setInterval(() => void lookAtOutbox(), OUTBOX_EVERY_MS)
  setInterval(() => void askAboutMail(), AI_EVERY_MS)
  void check()
}

async function lookAtOutbox() {
  if (!app.user || !deviceMailboxes.value.size || mailLock.value !== 'ready') return
  const { holdWaiting } = await import('~/mail/lib/device_drafts')
  await holdWaiting().catch(() => undefined)
}

/** New mail that a rule asks AI about, whichever device brought it in. Only the desktop app can. */
async function askAboutMail() {
  if (!app.user || !deviceMailboxes.value.size || mailLock.value !== 'ready') return
  if (await sortWaiting().catch(() => false)) await refreshQuietly()
}
// Once this device's keys are unlocked, or it has signed in to such a mailbox.
watch([mailLock, deviceMailboxes], () => {
  void lookAtOutbox()
  void askAboutMail()
})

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

// Turned on, here or for a mailbox: only mail that comes from now on notifies.
watch(
  () => [
    notificationsOn.value,
    ...(appState.mail?.accounts ?? []).filter((a) => a.notify !== false).map((a) => a.id),
  ],
  (now, before) => {
    if (now.join() === before.join()) return
    forgetSeen()
    void lookForNew()
  }
)

// Whoever signs in next starts with nothing of this account's on screen.
watch(
  () => app.user?.id,
  (id) => {
    Object.assign(folderState, { list: [], loaded: false })
    Object.assign(labelState, { list: [], loaded: false })
    resetStore()
    forgetSeen()
    if (id) void check()
  }
)
