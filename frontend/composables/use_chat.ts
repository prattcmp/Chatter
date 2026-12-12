/**
 * The chat client for the whole app session: opens once the keys are
 * unlocked, keeps up with new messages, and tells the page when to redraw.
 */
import { computed, ref, shallowRef, watch as watchRefs } from 'vue'
import { ChatClient } from '@shared/chat/client'
import { onForgetDevice } from '~/composables/use_e2ee'
import { anonymous, watchMailboxes } from '~/lib/anonymous'
import { api } from '~/lib/e2ee/api'
import type { E2eeClient } from '~/lib/e2ee/client'
import { forgetPushToken, pushToken } from '~/lib/native'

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
    const client = await e2ee.withLock(() =>
      ChatClient.open({ ...e2ee.forChats(), accountName, signedIn: api, anonymous })
    )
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
})

watchRefs([chat, pushToken], ([client, token]) => {
  if (client && token) quietly(run((c) => c.refreshNotifications(token)))
})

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
  keys = null
  chat.value = null
  stopWatching?.abort()
}

/** Signing out: take this browser's mailboxes away, but don't keep anyone waiting. */
onForgetDevice(async () => {
  forgetPushToken()
  if (!chat.value) return
  const leaving = quietly(run((client) => client.leaveBrowser()))
  await Promise.race([leaving, wait(LEAVE_TIMEOUT_MS)])
  stop()
})

export function useChat() {
  const list = computed(() => (void version.value, chat.value?.list() ?? []))
  return { chat, version, unsent, failed, list, start, stop, run, catchUp }
}
