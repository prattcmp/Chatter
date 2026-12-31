/**
 * The chat client for the whole app session: opens once the keys are
 * unlocked, keeps up with new messages, and tells the page when to redraw.
 */
import { computed, ref, shallowRef, watch as watchRefs } from 'vue'
import { ChatClient, type ShownNotification, threadOf } from '@shared/chat/client'
import { onForgetDevice } from '~/composables/use_e2ee'
import { anonymous, watchMailboxes } from '~/lib/anonymous'
import { api } from '~/lib/http'
import type { E2eeClient } from '~/lib/e2ee/client'
import { openChatId, pendingDraft, shareDraft, showChat } from '~/lib/chat'
import { appState } from '~/lib/app_state'
import { setBadge, suggestPlace } from '~/lib/areas'
import { router } from '~/router'
import {
  canNotify,
  clearNotifications,
  countChatsOnIcon,
  forgetPushToken,
  incomingShare,
  pushToken,
  resetFollowUps,
  syncFollowUps,
  tappedNotification,
} from '~/lib/native'
import { hasSecureStore, notificationChatStore } from '~/lib/secure_store'
import { enabledFollowUps } from '@shared/chat/follow_ups'

/** For anything the live connection missed, and people who haven't joined. */
const CATCH_UP_MS = 60_000
/** Between chats when setting up a new browser, to keep the page smooth. */
const SET_UP_PAUSE_MS = 150
const LEAVE_TIMEOUT_MS = 5000

const chat = shallowRef<ChatClient | null>(null)
const failed = ref(false)
/** Bumped after every change. The client itself isn't reactive. */
const version = ref(0)
const unsent = shallowRef(new Set<string>())
let keys: E2eeClient | null = null
let stopWatching: AbortController | null = null
let timer: ReturnType<typeof setInterval> | undefined
/** Whether it has looked for what came while the app was closed. */
let caughtUp = false

declare global {
  interface Window {
    /** Called by the iOS app (CapacitorView.swift). */
    chatterSendPending?: () => Promise<number | null>
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Does something with the client, one tab and one thing at a time. */
async function run<T>(work: (client: ChatClient) => Promise<T>): Promise<T> {
  const client = chat.value
  if (!client || !keys) throw new Error('Your chats are still loading.')
  try {
    return await client.exclusive(
      (locked) => keys!.withLock(locked),
      () => work(client)
    )
  } finally {
    unsent.value = new Set(await client.unsent())
    version.value++
  }
}

const quietly = (work: Promise<unknown>) =>
  work.catch((error) => console.warn('Chat sync failed', error))

async function start(e2ee: E2eeClient, accountName: string) {
  if (keys === e2ee) return
  keys = e2ee
  failed.value = false
  try {
    await e2ee.tidyInvitationKeys()
    const client = await e2ee.withLock(async () => {
      await makeRoomForLastChat(e2ee)
      return ChatClient.open({ ...e2ee.forChats(), accountName, signedIn: api, anonymous })
    })
    if (keys !== e2ee) return
    // Before the page has the client, so it opens on that chat straight away.
    await reopenLastChat(e2ee, client)
    if (keys !== e2ee) return
    chat.value = client
  } catch (error) {
    keys = null
    failed.value = true
    throw error
  }
  version.value++
  timer = setInterval(catchUp, CATCH_UP_MS)
  await catchUp()
  if (keys === e2ee) {
    caughtUp = true
    version.value++
  }
  quietly(watch())
  quietly(setUpRest(e2ee))
}

let catchingUp: Promise<unknown> | null = null

function catchUp() {
  if (!chat.value) return
  catchingUp ??= quietly(run((client) => client.catchUp(false))).finally(() => (catchingUp = null))
  return catchingUp
}
window.addEventListener('online', catchUp)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') catchUp()
  // Leaving: get what's unsent out while we still can (the iOS app gives us time).
  else quietly(sendPending())
})

// How many chats have something new, on the Messages tab.
watchRefs([chat, version], ([client]) =>
  setBadge('messages', client?.list().filter((item) => item.unread).length ?? 0)
)

/* ------------------------------- Last chat -------------------------------- */

/**
 * The chat that was open last on this device. The address holds it while the
 * app runs, but the apps always start on /chats, and iOS closes an app that's
 * been away for a while. Sealed like everything else in the store, never sent
 * anywhere, and gone when you sign out.
 */
const LAST_CHAT = 'lastChat'
let lastChat: string | null = null
/** You asked for a new chat while the chats were loading. */
let newChatFirst = false

/** Lets the new chat you asked for stay, rather than opening the last one once it loads. */
function keepNewChat() {
  if (!chat.value) newChatFirst = true
}

const has = (client: ChatClient, chatId: string) =>
  client.list().some(({ record }) => record.chatId === chatId)

/** Its record, empty until a chat is opened, so that it only ever needs replacing. */
async function makeRoomForLastChat(e2ee: E2eeClient) {
  const { store } = e2ee.forChats()
  if ((await store.get(LAST_CHAT)) === null) await store.put(LAST_CHAT, null)
}

/** After a fresh start: back to the chat you were in, unless something else is being opened. */
async function reopenLastChat(e2ee: E2eeClient, client: ChatClient) {
  try {
    lastChat = await e2ee.forChats().store.get<string>(LAST_CHAT)
    if (!lastChat || !has(client, lastChat)) return
    // A tapped notification or a link opens its own chat. A share from another
    // app waits on a new chat, for you to pick where it goes.
    if (openChatId.value || tappedNotification.value || incomingShare.value) return
    if (newChatFirst) return
    const { path, query } = router.currentRoute.value
    const hash = `#${lastChat}`
    if (path === '/chats') await router.replace({ path, query, hash })
    // Already on another tab: it's there when you come back to this one.
    else suggestPlace('messages', `/chats${hash}`)
  } catch (error) {
    // It starts on a new chat instead.
    console.warn('Last chat not reopened', error)
  }
}

watchRefs([chat, version, openChatId], ([client, , chatId]) => {
  const e2ee = keys
  if (!client || !e2ee || !chatId || chatId === lastChat || !has(client, chatId)) return
  lastChat = chatId
  // At once, not after a sync that's waiting for the server: the app may be gone by then.
  quietly(e2ee.forChats().store.replace(LAST_CHAT, chatId))
})

/* --------------------------------- Sending -------------------------------- */

/** Fastest retry while the page is open; rechecks start every 30s. */
const RETRY_MIN_MS = 15_000
/** iOS gives an app about 30s after it's left. */
const BACKGROUND_MS = 25_000
let retryTimer: ReturnType<typeof setTimeout> | undefined
let sendingPending: Promise<number | null> | null = null

/**
 * Sends what's unsent and looks again for people who haven't joined, if
 * it's time. Returns when to do it next (ms), or null.
 */
function sendPending(): Promise<number | null> {
  if (!chat.value) return Promise.resolve(null)
  sendingPending ??= run(async (client) => {
    await client.sendPending()
    return client.nextRetry()
  })
    .catch(async (error) => {
      console.warn('Sending failed', error)
      return (await chat.value?.nextRetry()) ?? null
    })
    .finally(() => (sendingPending = null))
  return sendingPending
}

/** Sooner than the next catch-up when something's due: a recheck, or a retry. */
async function scheduleRetry() {
  clearTimeout(retryTimer)
  const next = await chat.value?.nextRetry()
  if (next === null || next === undefined) return
  const delay = Math.max(next - Date.now(), RETRY_MIN_MS)
  if (delay >= CATCH_UP_MS) return // the catch-up comes first anyway
  retryTimer = setTimeout(() => quietly(sendPending()), delay)
}
watchRefs([chat, version], () => quietly(scheduleRetry()))

/** Other work that should go on while iOS gives the app time (videos). */
const backgroundWork = new Set<() => Promise<unknown>>()

/** Keeps the app working in the background until `work` settles (or time's up). */
export function addBackgroundWork(work: () => Promise<unknown>) {
  backgroundWork.add(work)
}

/**
 * For the iOS app, when it's left or woken in the background: sends what it
 * can in the time iOS allows, and says when to wake it next. Videos on their
 * way carry on meanwhile; the app waits for them too, up to the same limit.
 */
window.chatterSendPending = () =>
  Promise.race([
    Promise.all([
      sendPending(),
      ...[...backgroundWork].map((work) => work().catch(() => undefined)),
    ]).then(([next]) => next),
    wait(BACKGROUND_MS).then(async () => (await chat.value?.nextRetry()) ?? null),
  ])

/**
 * Notifications are on unless turned off, so every chat this phone is set up
 * in gets linked to it: all of them at launch, then each new one. A failure
 * waits for the next token, so it can't loop on `version`.
 */
let notifyFailedFor: string | null = null
let notifying = false
watchRefs([chat, pushToken, version], async ([client, token]) => {
  if (!client || !token || notifying || notifyFailedFor === token) return
  notifying = true
  try {
    // Again until none are left: chats set up meanwhile were skipped above.
    let waiting = await client.unnotified(token)
    while (waiting.length) {
      await run((c) => c.refreshNotifications(token))
      waiting = await client.unnotified(token)
    }
  } catch (error) {
    notifyFailedFor = token
    console.warn('Notifications not set up', error)
  } finally {
    notifying = false
  }
})

/**
 * What the notification extension needs to tell which chat a notification
 * is about, kept up to date in the Keychain; the reminders about unread
 * messages this phone gets; and notifications and reminders about messages
 * that have been read, deleted or have expired taken back, off the app's
 * icon too. Doesn't wait for the push token: none of it depends on it, and a change made right
 * after launch should apply to the next notification.
 */
let savedChats: string | null = null
let syncingNotifications = false
let notificationsAgain = false
watchRefs([chat, version], async ([client]) => {
  if (!client || !canNotify() || !hasSecureStore()) return
  if (syncingNotifications) {
    notificationsAgain = true
    return
  }
  syncingNotifications = true
  try {
    do {
      notificationsAgain = false
      const chats = await client.notificationChats()
      const json = JSON.stringify(chats)
      if (json !== savedChats) {
        await notificationChatStore.save(chats)
        savedChats = json
      }
      const stale = (shown: ShownNotification[]) => client.staleNotifications(shown)
      await syncFollowUps(enabledFollowUps(await client.followUpSettings()), stale)
      await clearNotifications(stale)
      // Not before it knows what came meanwhile: the icon would lose that for a moment.
      // After syncFollowUps, since the phone also counts the chats it still has reminders for.
      if (caughtUp && appState.user && chat.value === client) {
        const unread = client.list().filter((item) => item.unread)
        countChatsOnIcon(unread.map(({ record }) => threadOf(record.chatId)))
      }
    } while (notificationsAgain && chat.value === client)
  } catch (error) {
    console.warn('Notifications not updated', error)
  } finally {
    syncingNotifications = false
  }
})

// A tapped notification opens its chat, once the keys are unlocked.
watchRefs(
  [chat, tappedNotification],
  async ([client, tap]) => {
    if (!client || !tap) return
    tappedNotification.value = null
    const chatId = await client.chatForRing(tap.ref, tap.ring)
    if (chatId) showChat(chatId)
  },
  { immediate: true }
)

/* -------------------------- Disappearing messages ------------------------- */

let expiryTimer: ReturnType<typeof setTimeout> | undefined

/** Waits for the next message to expire, looking again at least every minute. */
function awaitExpiry() {
  clearTimeout(expiryTimer)
  const next = chat.value?.nextExpiry()
  if (!next) return
  const left = next - Date.now()
  expiryTimer = setTimeout(left > CATCH_UP_MS ? awaitExpiry : expire, Math.min(left, CATCH_UP_MS))
}

function expire() {
  // Off the screen first: erasing may have to wait its turn.
  version.value++
  quietly(run((client) => client.eraseExpired()))
}
watchRefs([chat, version], awaitExpiry)

/** A new browser joins its chats one by one, the most recent first. */
async function setUpRest(e2ee: E2eeClient) {
  while (keys === e2ee && (await run((client) => client.setUpNext()))) await wait(SET_UP_PAUSE_MS)
}

/* ---------------------------------- Live ---------------------------------- */

let arrived = false
let receiving = false

async function receive() {
  arrived = true
  if (receiving) return
  receiving = true
  while (arrived) {
    arrived = false
    await quietly(
      run(async (client) => {
        // Our other browsers may have written to the vault too.
        await client.vault.sync()
        await client.receive()
        await client.settleImages()
      })
    )
  }
  receiving = false
}

/** Keeps one live connection, reopened when it drops or our mailboxes change. */
async function watch() {
  const own = keys
  for (let delay = 1000; keys === own && chat.value;) {
    const boxes = await chat.value.boxes()
    if (!boxes.length) {
      await wait(1000)
      continue
    }
    const controller = new AbortController()
    stopWatching = controller
    const recheck = setInterval(async () => {
      const now = (await chat.value?.boxes()) ?? []
      if (now.length !== boxes.length) controller.abort()
    }, 1000)
    const openedAt = Date.now()
    try {
      const request = boxes.map(({ id, read }) => ({ id, read }))
      const closed = watchMailboxes(request, controller.signal, receive)
      receive() // whatever came in while we weren't connected
      await closed
    } catch {
      // Reconnect below.
    } finally {
      clearInterval(recheck)
    }
    if (controller.signal.aborted) continue
    delay = Date.now() - openedAt > 30_000 ? 1000 : Math.min(delay * 2, 30_000)
    await wait(delay)
  }
}

function stop() {
  clearInterval(timer)
  clearTimeout(retryTimer)
  caughtUp = false
  lastChat = null
  newChatFirst = false
  keys = null
  chat.value = null
  stopWatching?.abort()
}

/** Signing out: take this browser's mailboxes away, but don't keep anyone waiting. */
onForgetDevice(async () => {
  forgetPushToken()
  shareDraft.value = null
  pendingDraft.value = null
  // Whoever signs in next gets nothing about this account's chats.
  savedChats = null
  if (hasSecureStore()) {
    quietly(notificationChatStore.remove())
    quietly(clearNotifications(() => 'all'))
    quietly(resetFollowUps())
  }
  if (!chat.value) return
  const leaving = quietly(run((client) => client.leaveBrowser()))
  await Promise.race([leaving, wait(LEAVE_TIMEOUT_MS)])
  stop()
})

export function useChat() {
  const list = computed(() => (void version.value, chat.value?.list() ?? []))
  return { chat, version, unsent, failed, list, start, stop, run, catchUp, keepNewChat }
}
