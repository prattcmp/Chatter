/**
 * The iOS app (mobile/): a native shell around a bundled copy of this
 * frontend (so it opens offline), talking to the server at API_ORIGIN.
 *
 * Every call here is a no-op in a browser. Plugin code is loaded only inside
 * the app, and each plugin is checked before use.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ref, shallowRef } from 'vue'
import { toast } from 'vue-sonner'
import { desktop, nextBrowserToken, signInWithBrowser } from '~/lib/desktop'
import { API_ORIGIN, api, apiUrl } from '~/lib/http'
import { router } from '~/router'
import { send } from '~/components/navigation'
import { randomBytes, toB64, utf8 } from '@shared/e2ee/bytes'
import type { ShownNotification } from '@shared/chat/client'
import type { FollowUpId } from '@shared/chat/follow_ups'

export const isNativeApp = () => Capacitor.isNativePlatform()

/** The iOS app in particular (in a browser, iOS or not, this is false). */
export const isIosApp = () => Capacitor.getPlatform() === 'ios'

const available = (plugin: string) => isNativeApp() && Capacitor.isPluginAvailable(plugin)

/* ------------------------------ Social sign-in ----------------------------- */

/** The app's own plugin (mobile/ios/App/App/CapacitorView.swift). */
const WebAuthSession = registerPlugin<{
  start(options: { url: string; callbackPath: string }): Promise<{
    url?: string
    cancelled?: boolean
  }>
}>('WebAuthSession')

/**
 * Whether social sign-in should go through the system's sign-in sheet.
 * Google, Microsoft and Facebook refuse to sign in inside the app's WebView.
 */
export const usesSignInSheet = () => !!desktop || available('WebAuthSession')

/** Which kind of client this is, for flows that end differently in each. */
export const clientKind = (): 'web' | 'ios' | 'desktop' =>
  desktop ? 'desktop' : available('WebAuthSession') ? 'ios' : 'web'

/**
 * Opens a page that connects a mail account (Gmail, Microsoft 365) where
 * the provider allows it: this tab on the web, the sign-in sheet on iOS
 * (closed when the page reaches /auth/app-callback), the default browser on
 * the desktop. Resolves once the sheet closes (iOS) or straight away.
 */
export async function openConnectPage(url: string) {
  const kind = clientKind()
  if (kind === 'ios') {
    await WebAuthSession.start({ url, callbackPath: '/auth/app-callback' })
  } else if (kind === 'desktop') {
    // The desktop app opens other sites' links in the browser (desktop/src/main.ts).
    window.open(url, '_blank', 'noopener')
  } else {
    location.assign(url)
  }
}

/**
 * Opens a connect page from the iOS or desktop app and waits for the token
 * it hands back (through /auth/app-callback): the sign-in sheet's address
 * on iOS, a chatter:// link from the browser on the desktop. Null if the
 * sheet was closed or nothing came.
 */
export async function connectAndWait(url: string) {
  if (clientKind() === 'ios') return signInWithSheet(url)
  const token = nextBrowserToken()
  // The desktop app opens other sites' links in the browser (desktop/src/main.ts).
  window.open(url, '_blank', 'noopener')
  return token
}

/** A random verifier, kept here, and the challenge (its SHA-256) that goes with a request. */
export async function verifierAndChallenge() {
  const verifier = toB64(randomBytes(32))
  const digest = await crypto.subtle.digest('SHA-256', utf8(verifier))
  return { verifier, challenge: toB64(new Uint8Array(digest)) }
}

/** Runs a sign-in in the system's sheet. Its token, or null if it was closed. */
async function signInWithSheet(url: string) {
  const result = await WebAuthSession.start({ url, callbackPath: '/auth/app-callback' })
  if (result.cancelled || !result.url) return null
  return new URL(result.url).searchParams.get('token')
}

/**
 * "Continue with <provider>" in the app. The flow runs in the sign-in sheet,
 * or in the browser from the desktop app;
 * the result is then redeemed with a verifier that never left this page,
 * so a leaked callback URL is useless on its own (see AppSignInService).
 * `remember` is the "Keep me signed in" box, applied when redeeming: the
 * sheet has a session of its own.
 */
export async function signInWithProvider(provider: string, remember = true) {
  const verifier = toB64(randomBytes(32))
  const digest = await crypto.subtle.digest('SHA-256', utf8(verifier))
  const challenge = toB64(new Uint8Array(digest))

  // Older app builds load the site itself: there the path is same-origin.
  const url = new URL(apiUrl(`/auth/${encodeURIComponent(provider)}/app`), location.href)
  url.searchParams.set('challenge', challenge)

  let token: string | null
  try {
    token = desktop
      ? await signInWithBrowser(url.toString())
      : await signInWithSheet(url.toString())
  } catch {
    toast.error("Couldn't open the sign-in page. Please try again.")
    return
  }
  // Signs in this app's own session (kept in the Keychain jar, lib/http.ts).
  if (token) {
    await send('POST', '/auth/app-handoff', { token, verifier, remember: remember ? '1' : '0' })
  }
}

/* ---------------------------------- Theme --------------------------------- */

type Theme = 'system' | 'light' | 'dark'

/** The app's own plugin (mobile/ios/App/App/CapacitorView.swift). */
const Appearance = registerPlugin<{ setTheme(options: { theme: Theme }): Promise<void> }>(
  'Appearance'
)

/**
 * Mirrors the theme setting natively, so the window around the page (status
 * bar, the background while a page loads) matches it, from launch onward.
 */
export function syncNativeTheme(theme: Theme) {
  if (!available('Appearance')) return
  Appearance.setTheme({ theme }).catch((error) => console.warn('Theme sync failed', error))
}

/* ---------------------------------- Photos -------------------------------- */

/** The app's own plugin (mobile/ios/App/App/CapacitorView.swift). */
const Photos = registerPlugin<{
  save(options: { data: string }): Promise<{ saved: boolean; denied?: boolean }>
  /** A video comes in pieces: too big to cross to the app in one go. */
  startVideo(): Promise<{ id: string }>
  appendVideo(options: { id: string; data: string }): Promise<void>
  finishVideo(options: { id: string }): Promise<{ saved: boolean; denied?: boolean }>
}>('Photos')

/** Whether images can go straight into the iPhone's photo library. */
export const canSaveToPhotos = () => available('Photos')

/** Adds an image to the photo library (standard base64). False if not allowed. */
export async function saveToPhotoLibrary(data: string) {
  const { saved } = await Photos.save({ data })
  return saved
}

/** Pieces of a video sent to the app at a time. */
const BRIDGE_CHUNK = 3 * 1024 * 1024

export function toBase64(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/** Adds an MP4 to the photo library. False if not allowed. */
export async function saveVideoToPhotoLibrary(video: Blob) {
  const { id } = await Photos.startVideo()
  for (let start = 0; start < video.size; start += BRIDGE_CHUNK) {
    const piece = new Uint8Array(await video.slice(start, start + BRIDGE_CHUNK).arrayBuffer())
    await Photos.appendVideo({ id, data: toBase64(piece) })
  }
  const { saved } = await Photos.finishVideo({ id })
  return saved
}

/* ------------------------------ Link previews ------------------------------ */

/** The app's own plugin (mobile/ios/App/App/CapacitorView.swift). */
const LinkPreviews = registerPlugin<{
  fetch(options: { url: string }): Promise<{ title?: string; thumb?: string }>
}>('LinkPreview')

/**
 * Whether this device can make link previews. Only the app can: a web page
 * can't read other sites, and we won't fetch them for it (our server would
 * then learn what people send).
 */
export const canPreviewLinks = () => available('LinkPreview')

/** The title and a small JPEG (base64) for `url`, fetched by this phone. */
export async function fetchLinkPreview(url: string) {
  return LinkPreviews.fetch({ url })
}

/* ---------------------------------- Venmo --------------------------------- */

/**
 * Opens Venmo with a payment filled in (shared/venmo.ts). The iPhone app
 * opens the Venmo app, or Venmo's website if it isn't installed: opening an
 * address no app takes doesn't fail, it answers `completed: false`. (Asking
 * first, with canOpenUrl, would need Venmo listed in Info.plist.) A web page
 * can't tell whether an app is there, so elsewhere it's always the website,
 * which the desktop app opens in the browser. False if nothing opened.
 */
export async function openVenmo({ app, web }: { app: string; web: string }) {
  if (!available('AppLauncher')) {
    window.open(web, '_blank', 'noopener,noreferrer')
    return true
  }
  const { AppLauncher } = await import('@capacitor/app-launcher')
  const opens = async (url: string) => {
    try {
      const { completed } = await AppLauncher.openUrl({ url })
      return completed
    } catch {
      return false
    }
  }
  return (await opens(app)) || (await opens(web))
}

/* ------------------------------ Notifications ------------------------------ */

const PUSH_TIMEOUT_MS = 15_000

/** Whether this is the iOS app, where chats can send notifications. */
export const canNotify = () => available('PushNotifications')

/** This phone's APNs token, once it's registered with our server. */
export const pushToken = ref<string | null>(null)
let registering: Promise<string | null> | null = null

/**
 * Asks to send notifications and registers this device. Call once the keys
 * are unlocked, so the prompt appears when it makes sense. Notifications
 * never carry the content, not even sealed: they say "New message", and
 * only the phone knows which chat (NotificationService.swift). Returns the
 * token, or null if notifications aren't allowed.
 */
export async function enablePushNotifications() {
  if (!canNotify()) return null
  if (pushToken.value) return pushToken.value
  registering ??= register().finally(() => (registering = null))
  return registering
}

async function register() {
  const { PushNotifications } = await import('@capacitor/push-notifications')
  let { receive } = await PushNotifications.checkPermissions()
  if (receive === 'prompt' || receive === 'prompt-with-rationale') {
    const requested = await PushNotifications.requestPermissions()
    receive = requested.receive
  }
  if (receive !== 'granted') return null

  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const timeout = setTimeout(() => reject(new Error('Timed out')), PUSH_TIMEOUT_MS)
  const listeners = [
    await PushNotifications.addListener('registration', ({ value }) => resolve(value)),
    await PushNotifications.addListener('registrationError', ({ error }) =>
      reject(new Error(error))
    ),
  ]
  try {
    await PushNotifications.register()
    const token = await promise
    await api('POST', '/push/registration', { token })
    pushToken.value = token
    return token
  } finally {
    clearTimeout(timeout)
    for (const listener of listeners) listener.remove()
  }
}

/**
 * A tapped notification about a chat, until the chat client (which may wait
 * for a PIN) works out which one and opens it (see use_chat.ts).
 */
export const tappedNotification = ref<{ ref: string; ring: string } | null>(null)

function openNotification(data: Record<string, unknown> | undefined) {
  const { ref: messageRef, ring } = data ?? {}
  const tap = typeof messageRef === 'string' && typeof ring === 'string'
  const open = () => {
    if (tap) tappedNotification.value = { ref: messageRef, ring }
  }
  // Only once on /chats: going there would drop the chat's #hash.
  if (router.currentRoute.value.path === '/chats') open()
  else void router.push('/chats').then(open)
}

/** Signing out: whoever signs in next registers this phone again. */
export function forgetPushToken() {
  pushToken.value = null
}

/**
 * Takes notifications out of Notification Center: the ones `stale` picks
 * (by id), or all of them. The extension tags each with its chat
 * (`thread`), and each keeps the mailbox ref it came with, so ones about
 * messages that were read or have disappeared can go too. That includes
 * reminders about unread messages that have already been shown.
 */
export async function clearNotifications(
  stale: (shown: ShownNotification[]) => Promise<string[]> | string[] | 'all'
) {
  if (!canNotify()) return
  const { PushNotifications } = await import('@capacitor/push-notifications')
  const { notifications } = await PushNotifications.getDeliveredNotifications()
  if (!notifications.length) return
  const shown = notifications.map(({ id, data }) => ({
    id,
    thread: typeof data?.thread === 'string' ? data.thread : undefined,
    ref: typeof data?.ref === 'string' ? data.ref : undefined,
  }))
  const picked = await stale(shown)
  if (picked === 'all') return PushNotifications.removeAllDeliveredNotifications()
  const ids = new Set(picked)
  if (!ids.size) return
  await PushNotifications.removeDeliveredNotifications({
    notifications: notifications.filter((n) => ids.has(n.id)),
  })
}

/* -------------------------- Unread message reminders ----------------------- */

/**
 * The app's own plugin (mobile/ios/App/App/CapacitorView.swift): reminders
 * about unread messages, which the notification extension schedules on the
 * phone (FollowUps.swift, and shared/chat/follow_ups.ts for what they are).
 */
const FollowUps = registerPlugin<{
  /** Which reminders this phone gets. Ones turned off are taken back. */
  configure(options: { on: FollowUpId[] }): Promise<void>
  /** Reminders still to come, and each chat's series (by its oldest unread message). */
  list(): Promise<{ pending: ShownNotification[]; series: { thread: string; ref: string }[] }>
  /** Takes back these reminders, and these chats' series, which the next message starts again. */
  cancel(options: { ids: string[]; threads: string[] }): Promise<void>
  /** The chat on screen, whose messages are read as they come: no reminders for them. */
  showing(options: { thread: string | null }): Promise<void>
  /** Clears everything, on signing out. */
  reset(): Promise<void>
  addListener(
    event: 'tap',
    listener: (data: { ref?: string; ring?: string }) => void
  ): Promise<{ remove(): Promise<void> }>
}>('FollowUps')

/** Whether this phone can remind about unread messages (app versions with the plugin). */
export const canFollowUp = () => available('FollowUps')

let configuredFollowUps: string | null = null

/**
 * Tells the phone which reminders are on, and takes back the ones (and the
 * series) about messages `stale` picks: read, deleted or gone.
 */
export async function syncFollowUps(
  on: FollowUpId[],
  stale: (shown: ShownNotification[]) => Promise<string[]>
) {
  if (!canFollowUp()) return
  const key = on.join(' ')
  if (key !== configuredFollowUps) {
    await FollowUps.configure({ on })
    configuredFollowUps = key
  }
  const { pending, series } = await FollowUps.list()
  const ids = await stale(pending)
  const threads = await stale(series.map((one) => ({ id: one.thread, ...one })))
  if (ids.length || threads.length) await FollowUps.cancel({ ids, threads })
}

/** Signing out: no reminders about this account's chats. */
export async function resetFollowUps() {
  configuredFollowUps = null
  if (canFollowUp()) await FollowUps.reset()
}

let shownThread: string | null = null

function reportShownChat() {
  if (!canFollowUp()) return
  const thread = document.visibilityState === 'visible' ? shownThread : null
  FollowUps.showing({ thread }).catch((error) => console.warn('Reminders not updated', error))
}

/**
 * Says which chat is on screen (by its notification `thread`) until the
 * returned function is called. Only while the app itself is on screen.
 */
export function showingChat(thread: string) {
  shownThread = thread
  reportShownChat()
  return () => {
    if (shownThread !== thread) return
    shownThread = null
    reportShownChat()
  }
}

/* -------------------------------- Icon badge ------------------------------- */

/**
 * The app's own plugin (mobile/ios/App/App/IconBadgePlugin.swift): the number
 * on the app's icon, which is what the Messages and Email tabs show together
 * (lib/areas.ts). The phone keeps count while the app is closed.
 */
const IconBadge = registerPlugin<{
  /** Every chat with something unread, by its notification `thread`. */
  chats(options: { unread: string[] }): Promise<void>
  mail(options: UnreadMail): Promise<void>
  /** Back to nothing, on signing out (after FollowUps.reset: it counts those chats too). */
  clear(): Promise<void>
}>('IconBadge')

/** Unread mail in the Inbox: the server's, and Private mail. Left out: not known just now. */
export type UnreadMail = { server?: number; own?: number }

const onIcon = (work: () => Promise<void>) => {
  if (!available('IconBadge')) return
  work().catch((error) => console.warn('Icon badge not updated', error))
}

export const countChatsOnIcon = (unread: string[]) => onIcon(() => IconBadge.chats({ unread }))
export const countMailOnIcon = (unread: UnreadMail) => onIcon(() => IconBadge.mail(unread))

/** Signed out, here or from elsewhere: nothing on the icon, and no reminders about its chats. */
export const clearIconBadge = () =>
  onIcon(async () => {
    await resetFollowUps()
    await IconBadge.clear()
  })

/* ---------------------------------- Sharing ------------------------------- */

/** The app's own plugin (mobile/ios/App/App/ShareInboxPlugin.swift). */
const ShareInbox = registerPlugin<{
  take(): Promise<{ text?: string; image?: string; video?: { size: number } }>
  /** Part of the shared video, base64. It stays in the app's storage until the next share. */
  readVideo(options: { offset: number; length: number }): Promise<{ data: string }>
  addListener(event: 'shared', listener: () => void): Promise<{ remove(): Promise<void> }>
}>('ShareInbox')

/**
 * A video shared from another app. It can be far too big to bring into the
 * page, so it's read a piece at a time while it's re-encoded.
 */
export type SharedVideo = {
  name: string
  size: number
  read(start: number, end: number): Promise<Uint8Array>
}

/** A link, text, photo or video shared to Chatter from another app, until it's given a chat. */
export type IncomingShare = { text: string; image: File | null; video?: SharedVideo | null }

/**
 * What was just shared to Chatter from another app's share sheet, until
 * the chat list asks which chat it's for (see layouts/chat.vue).
 */
export const incomingShare = shallowRef<IncomingShare | null>(null)

function fromBase64(data: string) {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Bytes `start` to `end` of the shared video, in pieces the app hands over. */
async function readSharedVideo(start: number, end: number) {
  const out = new Uint8Array(end - start)
  for (let offset = start; offset < end; offset += BRIDGE_CHUNK) {
    const length = Math.min(BRIDGE_CHUNK, end - offset)
    const { data } = await ShareInbox.readVideo({ offset, length })
    const piece = fromBase64(data)
    out.set(piece.subarray(0, length), offset - start)
    if (piece.length < length) return out.subarray(0, offset - start + piece.length)
  }
  return out
}

/** Picks up a share the extension left for the app, and goes to the chats. */
async function takeShare() {
  const { text, image, video } = await ShareInbox.take().catch(() => ({}) as Record<string, never>)
  if (!text && !image && !video) return
  incomingShare.value = {
    text: text ?? '',
    // The extension already made it a JPEG without the photo's metadata.
    image: image ? new File([fromBase64(image)], 'Shared image.jpg', { type: 'image/jpeg' }) : null,
    // Re-encoded here before it's sent, which leaves its metadata behind.
    video: video && { name: 'Shared video', size: video.size, read: readSharedVideo },
  }
  if (router.currentRoute.value.path !== '/chats') void router.push('/chats')
}

/* ------------------------------- Texted codes ------------------------------ */

type Listening = Promise<{ remove(): Promise<void> }>

/** The app's own plugin (mobile/ios/App/App/CapacitorView.swift). */
const OneTimeCode = registerPlugin<{
  start(options: { value: string; numeric: boolean; session: number }): Promise<void>
  stop(): Promise<void>
  addListener(event: 'change', listener: (event: { value: string }) => void): Listening
  addListener(event: 'end', listener: (event: { session: number }) => void): Listening
  addListener(event: 'submit', listener: () => void): Listening
}>('OneTimeCode')

/** The page's code field the keyboard is typing into, through the plugin. */
let codeField: HTMLInputElement | null = null
/**
 * Counts takeovers. Tapping the field again ends the last one (the page
 * takes the keyboard back for a moment) just as the next begins, so an
 * end only counts if it's for the latest.
 */
let codeSession = 0

function releaseCodeField() {
  codeField?.removeAttribute('data-native-focus')
  codeField = null
}

/**
 * Texts are bound to the server's domain, and WebKit won't offer them on
 * capacitor://localhost. So the keyboard for any one-time-code field types
 * into a native field instead, which iOS does fill in from Messages.
 */
function takeOverCodeField(event: FocusEvent) {
  const input = event.target
  if (!(input instanceof HTMLInputElement) || input.autocomplete !== 'one-time-code') return
  if (codeField !== input) releaseCodeField()
  codeField = input
  // Still looks focused (styles/field.ts), as the page's focus moves away.
  input.setAttribute('data-native-focus', '')
  codeSession += 1
  OneTimeCode.start({
    value: input.value,
    numeric: input.inputMode === 'numeric',
    session: codeSession,
  }).catch(releaseCodeField)
}

function typedCode({ value }: { value: string }) {
  const input = codeField
  if (!input?.isConnected) return
  input.value = value
  // For v-model, and anything else watching the field.
  input.dispatchEvent(new Event('input', { bubbles: true }))
  // The number pad has no return key: a whole code sends itself.
  if (input.inputMode === 'numeric' && /^\d{6}$/.test(value)) input.form?.requestSubmit()
}

async function listenForCodes() {
  document.addEventListener('focusin', takeOverCodeField)
  // Tapping anywhere else on the page puts the keyboard away, as it would for a web field.
  document.addEventListener('pointerdown', (event) => {
    if (codeField && event.target !== codeField) void OneTimeCode.stop()
  })
  router.afterEach(() => {
    if (codeField) void OneTimeCode.stop()
  })
  await OneTimeCode.addListener('change', typedCode)
  await OneTimeCode.addListener('submit', () => codeField?.form?.requestSubmit())
  await OneTimeCode.addListener('end', ({ session }) => {
    if (session === codeSession) releaseCodeField()
  })
}

/* --------------------------------- Startup -------------------------------- */

/** Opens a link to the server's site (a universal link, e.g. a magic link) inside the app. */
function visit(url: string) {
  const target = new URL(url, API_ORIGIN || location.origin)
  if (target.origin === new URL(API_ORIGIN || location.origin).origin) {
    void router.push(`${target.pathname}${target.search}${target.hash}`)
  }
}

/**
 * Listeners that must exist from the start: universal links (magic links,
 * invites) and taps on notifications, which can be what launched the app.
 */
export async function setUpNativeApp() {
  if (!isNativeApp()) return

  // The page's theme (see theme.js) wins over whatever was saved,
  // e.g. after the app was reinstalled.
  const theme = document.documentElement.dataset.theme
  syncNativeTheme(theme === 'light' || theme === 'dark' ? theme : 'system')

  if (available('App')) {
    const { App } = await import('@capacitor/app')
    await App.addListener('appUrlOpen', ({ url }) => visit(url))
  }

  if (available('PushNotifications')) {
    const { PushNotifications } = await import('@capacitor/push-notifications')
    await PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) =>
      openNotification(notification.data)
    )
  }

  if (canFollowUp()) {
    // A tapped reminder opens its chat, like the notification it's about.
    await FollowUps.addListener('tap', (data) => openNotification(data))
    document.addEventListener('visibilitychange', reportShownChat)
    // Whatever an earlier page load said is on screen no longer is.
    reportShownChat()
  }

  if (available('OneTimeCode')) await listenForCodes()

  if (available('ShareInbox')) {
    // Shared while the app was in the background, or what launched it.
    await ShareInbox.addListener('shared', takeShare)
    await takeShare()
  }
}
