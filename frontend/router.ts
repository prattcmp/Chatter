/**
 * The app's pages, at the same URLs the server knows. Before a page shows,
 * its data is fetched as JSON from that same URL (the server answers a
 * fetch with what used to be the page's props). If the server says to go
 * elsewhere (signed out, a step done), the router goes there instead.
 *
 * Each page picks its layout with `defineOptions({ layout })` (App.vue).
 */
import { computed, ref, shallowRef } from 'vue'
import {
  createRouter,
  createWebHistory,
  type RouteLocationNormalized,
  type RouteRecordRaw,
} from 'vue-router'
import { STARTUP_WAIT_MS, retryDelay, timeBudget } from '@shared/startup'
import { Capacitor } from '@capacitor/core'
import { ApiError, OfflineError, REQUEST_TIMEOUT_MS, bundled, request } from '~/lib/http'
import {
  PAGE_CACHE_PREFIX,
  appState,
  ensureAppState,
  forgetAppState,
  forgetSavedAppState,
  hasSavedUser,
  refreshAppState,
} from '~/lib/app_state'
import { showFlash } from '~/lib/flash'
import { trackAreas } from '~/lib/areas'
import { mailRoutes } from '~/mail/routes'
import { calendarRoutes } from '~/calendar/routes'

const pages = import.meta.glob('./pages/**/*.vue')
const page = (name: string) => pages[`./pages/${name}.vue`]

declare module 'vue-router' {
  interface RouteMeta {
    /** Shown without asking the server (its data, if any, comes from a form's reply). */
    local?: boolean
    /** Can open offline with the last data it had (the chats, Settings). */
    offline?: boolean
    /**
     * Opens at once with the data it had earlier in this session (switching
     * back to the chats from another tab), and checks with the server after.
     */
    keep?: boolean
    /**
     * Loads its own data (the Email and Calendar tabs), so the router asks
     * the server only when nobody is signed in: it then sends us to sign-in,
     * and back to this page after.
     */
    own?: boolean
  }
}

/** Pages with data from the server at their own URL. */
const SERVER_PAGES: [path: string, name: string][] = [
  ['/start', 'auth/name'],
  ['/login', 'auth/login'],
  ['/login/password', 'auth/password'],
  ['/login/code', 'auth/check_phone'],
  ['/login/verify', 'auth/verify'],
  ['/auth/check-email', 'auth/check_email'],
  ['/auth/magic/:token', 'auth/magic'],
  ['/invites/stop/:key', 'invites/stop'],
  ['/account/setup', 'auth/setup'],
  ['/settings/security', 'settings/security'],
  ['/settings/messages', 'settings/messages'],
  ['/settings/appearance', 'settings/appearance'],
  ['/settings/phone', 'settings/phone'],
  ['/settings/email', 'settings/sign-in-email'],
  ['/settings/sign-in-email/confirm/:token', 'settings/sign_in_email_confirm'],
  ['/settings/security/confirm', 'settings/confirm'],
  ['/settings/security/confirm/link', 'settings/confirm_link_sent'],
  ['/settings/security/two-factor', 'settings/two_factor'],
  ['/settings/security/two-factor/sms', 'settings/two_factor_sms'],
  ['/settings/security/recovery-key', 'settings/recovery_key'],
  ['/settings/account/delete', 'settings/delete_account'],
]

/**
 * Pages besides the chats that open offline, as they last looked: much of
 * Settings lives on the device (PIN lock, saved password, the vault's
 * allowlist and image and disappearing-message settings, theme and text size).
 */
const OFFLINE_PAGES = ['/settings/security', '/settings/messages', '/settings/appearance']

const routes: RouteRecordRaw[] = [
  // The homepage, for visitors to the website. The signed in, the apps, and
  // a server with sign-in off (one person's own) open on the chats. A local
  // route, so the server never sees `/` and never saves it as the page to
  // come back to after signing in.
  {
    path: '/',
    component: page('home'),
    meta: { local: true },
    beforeEnter: () =>
      appState.user || !appState.authEnabled || bundled || Capacitor.isNativePlatform()
        ? '/chats'
        : true,
  },
  // Old bookmarks: the app opens on chat.
  { path: '/dashboard', redirect: '/chats' },
  {
    path: '/chats',
    component: page('chats/show'),
    meta: { offline: true, keep: true },
    props: propsFor,
  },
  ...mailRoutes,
  ...calendarRoutes,
  ...SERVER_PAGES.map(([path, name]): RouteRecordRaw => ({
    path,
    component: page(name),
    meta: { offline: OFFLINE_PAGES.includes(path) },
    props: propsFor,
  })),
  // How Chatter's security compares with Signal's and WhatsApp's. Public and
  // static (its data is in the bundle), so anyone can open it, signed in or not.
  {
    path: '/compare',
    component: page('compare'),
    meta: { local: true },
  },
  // New recovery codes: only in the reply that made them (see nextPageProps).
  {
    path: '/settings/security/recovery-codes',
    component: page('settings/recovery_codes'),
    meta: { local: true },
    props: propsFor,
    beforeEnter: () => (handedOver ? true : '/settings/security'),
  },
  {
    path: '/:path(.*)*',
    component: page('errors/not_found'),
    meta: { local: true },
  },
]

type Props = Record<string, unknown>

/**
 * Each page's data from the server, by its URL (without the #fragment). The
 * page being left keeps its own until it's gone: data for the next page
 * arrives first and must never reach the old one.
 */
const propsByPath = shallowRef(new Map<string, Props>())
const keyOf = (route: { fullPath: string }) => route.fullPath.replace(/#.*$/, '')
function propsFor(route: RouteLocationNormalized) {
  return propsByPath.value.get(keyOf(route)) ?? {}
}
/**
 * Bumped with every page load (not with a #fragment change), so App.vue
 * mounts the page afresh, like a page load would: its forms start over.
 */
export const pageVersion = ref(0)

let loadedPage = false

function setProps(route: RouteLocationNormalized, props: Props) {
  // Counted once the page is shown (afterEach): bumping it now would
  // remount the page being left, with its old data.
  loadedPage = true
  const next = new Map(propsByPath.value)
  next.set(keyOf(route), props)
  propsByPath.value = next
}

/** The current page's data, as the router last showed it. */
const currentProps = computed(() => propsFor(router.currentRoute.value))

/** The current page's data, for its layouts (e.g. whether chat is on). */
export function usePageProps<T extends object>() {
  return computed(() => currentProps.value as T)
}

/** Why the page couldn't be shown, if it couldn't (App.vue shows that instead). */
export const pageFailure = ref<'offline' | 'not_found' | 'server_error' | null>(null)

/** A request for the next page's data is under way (for a progress bar). */
export const loading = ref(false)

/**
 * Data for the next page that came with a form's reply (the recovery codes),
 * used once instead of fetching. Never kept in history or storage.
 */
let handedOver: Record<string, unknown> | null = null
export function nextPageProps(props: Record<string, unknown>) {
  handedOver = props
}

/** Loads the current page again ("Try again" on the offline and error pages). */
export function retryPage() {
  void router.replace({ path: router.currentRoute.value.fullPath, force: true })
}

const OFFLINE_KEY = (path: string) => `${PAGE_CACHE_PREFIX}${path}`

/** The page shows what it had last time, because the server couldn't be reached. */
export const pageFromCache = ref(false)

/**
 * Keeps a copy of the pages that open offline, so they do even if they
 * weren't visited while online. Run once after the app starts; quiet about
 * any failure (the copies just stay as they were).
 */
export async function saveOfflinePages() {
  if (!appState.user || !appState.authEnabled || appState.offline) return
  const here = router.currentRoute.value.path
  for (const path of OFFLINE_PAGES) {
    if (path === here) continue
    try {
      const reply = await request('GET', path)
      if (!reply.next) remember(path, withoutFlash(reply.body, false))
    } catch {
      // Offline or refused: keep the last copy.
    }
  }
}

// Back online on a page shown from its copy: load it for real, so its forms
// (and password challenges) work again.
window.addEventListener('online', () => {
  if (pageFromCache.value) retryPage()
})

/**
 * Until the first page is shown, what's left of the time it may wait for
 * the server, for the app state and the page's data together. Nothing is on
 * screen until then (see shared/startup.ts), so a connection that's there
 * but barely works (no `offline` event, requests that hang) must not keep
 * it blank: with a copy to open, the page opens from it after
 * STARTUP_WAIT_MS; without one, the offline page shows after one request's
 * timeout rather than two.
 */
let startupLeft: (() => number) | null = null
let firstPage = true

function startupTimeout(to: RouteLocationNormalized) {
  if (!firstPage) return undefined
  startupLeft ??= timeBudget(
    to.meta.offline && hasSavedUser() && remembered(to.path) ? STARTUP_WAIT_MS : REQUEST_TIMEOUT_MS
  )
  return startupLeft()
}

/**
 * The first page opened from its copy because the server was slow or
 * unreachable: keep trying it in the background (no `online` event comes
 * when the connection was "on" all along), then load the page for real.
 */
async function reconnectAfterSlowStart() {
  const account = appState.user?.id
  for (let attempt = 0; ; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, retryDelay(attempt)))
    await refreshAppState().catch(() => undefined)
    if (!appState.offline) break
  }
  if (!pageFromCache.value) return
  // The chats work from this device either way, and loading them again would
  // remount the open chat and lose what's being typed: only if the account
  // changed (signed out elsewhere, say). Other pages load again so their forms work.
  const onChats = router.currentRoute.value.path === '/chats'
  if (!onChats || appState.user?.id !== account) retryPage()
  else void saveOfflinePages()
}

/**
 * Single-use password challenges stay out of the stored copy: they're only
 * good online, and localStorage is readable by anything running on the page.
 */
const NOT_KEPT_OFFLINE = ['challenge', 'challenges']

function remember(path: string, props: Record<string, unknown>) {
  try {
    const kept = Object.fromEntries(
      Object.entries(props).filter(([key]) => !NOT_KEPT_OFFLINE.includes(key))
    )
    localStorage.setItem(OFFLINE_KEY(path), JSON.stringify(kept))
  } catch {
    // Not available offline then.
  }
}

function remembered(path: string): Record<string, unknown> | null {
  try {
    const raw = localStorage.getItem(OFFLINE_KEY(path))
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

/** Where to go when the server says we aren't signed in. */
const signInPage = () => (appState.authEnabled ? '/login' : '/start')

/** The page's data without its toast, which is shown unless `show` is false. */
function withoutFlash(body: unknown, show = true) {
  if (!body || typeof body !== 'object') return {}
  const { flash, ...props } = body as Record<string, unknown>
  if (show) showFlash(flash as never)
  return props
}

/** The data of `keep` pages this session, for the account it was loaded for. */
const kept = new Map<string, { account: number | undefined; props: Props }>()

/**
 * Asks the server about a page that opened with the data it already had. If
 * it has somewhere else to send us (signed out elsewhere, say), the page
 * loads again, which goes there.
 */
async function recheck(path: string) {
  const account = appState.user?.id
  try {
    const reply = await request('GET', path)
    if (appState.user?.id !== account) return
    const stillHere = router.currentRoute.value.path === path
    if (reply.next && stillHere) return retryPage()
    if (!reply.next) {
      const props = withoutFlash(reply.body, stillHere)
      kept.set(path, { account, props })
      remember(path, props)
    }
  } catch (error) {
    // Offline, or trouble on the server: the page works from this device.
    const signedOut = error instanceof ApiError && error.status === 401
    if (signedOut && router.currentRoute.value.path === path) retryPage()
  }
}

/** Whether the page being opened comes from its copy (applied once it's shown). */
let fromCache = false

/** Once a page is shown, only its data needs keeping. */
function forgetOthers(route: RouteLocationNormalized) {
  const key = keyOf(route)
  const props = propsByPath.value.get(key)
  propsByPath.value = new Map(props ? [[key, props]] : [])
}

const onlyHashChanged = (to: RouteLocationNormalized, from: RouteLocationNormalized) =>
  from.matched.length > 0 &&
  to.path === from.path &&
  JSON.stringify(to.query) === JSON.stringify(from.query) &&
  to.hash !== from.hash

export const router = createRouter({
  history: createWebHistory(),
  routes,
})

trackAreas(router)

router.beforeEach(async (to) => {
  // Who is signed in decides where sign-in redirects go. Offline, the saved copy.
  loading.value = true
  try {
    await ensureAppState({ timeoutMs: startupTimeout(to) }).catch(() => undefined)
  } finally {
    loading.value = false
  }
})

router.beforeResolve(async (to, from) => {
  // Switching chats only changes the #fragment, which the server never sees.
  if (onlyHashChanged(to, from)) {
    fromCache = pageFromCache.value
    return true
  }
  fromCache = false

  if (to.meta.local) {
    setProps(to, handedOver ?? {})
    handedOver = null
    pageFailure.value = null
    return true
  }

  if (to.meta.own && appState.user) {
    pageFailure.value = null
    return true
  }

  // From the same page it's a reload ("Try again"), which asks first.
  const known = to.meta.keep && to.path !== from.path ? kept.get(to.path) : undefined
  if (known && appState.user && known.account === appState.user.id) {
    setProps(to, known.props)
    pageFailure.value = null
    void recheck(to.path)
    return true
  }

  // The server sees the path and query, never the #fragment.
  const path = to.fullPath.replace(/#.*$/, '')
  loading.value = true
  try {
    const reply = await request('GET', path, undefined, {
      page: from.fullPath,
      timeoutMs: startupTimeout(to),
    })
    if (reply.next) {
      withoutFlash(reply.body)
      return reply.next
    }
    const props = withoutFlash(reply.body)
    setProps(to, props)
    if (to.meta.offline) remember(to.path, props)
    if (to.meta.keep) kept.set(to.path, { account: appState.user?.id, props })
    pageFailure.value = null
    return true
  } catch (error) {
    if (error instanceof OfflineError) {
      const props = to.meta.offline ? remembered(to.path) : null
      if (props && appState.user) {
        setProps(to, props)
        fromCache = true
        pageFailure.value = null
      } else {
        pageFailure.value = 'offline'
      }
      return true
    }
    if (error instanceof ApiError && error.status === 401) {
      // The page being left may still show the account: forget it once it's gone.
      forgetSavedAppState()
      signOutAfterNavigation = true
      return to.path === signInPage() ? true : signInPage()
    }
    showFlash(error instanceof ApiError ? error.body?.flash : null)
    pageFailure.value =
      error instanceof ApiError && error.status === 404 ? 'not_found' : 'server_error'
    return true
  } finally {
    loading.value = false
  }
})

let signOutAfterNavigation = false

router.afterEach((to, _from, failure) => {
  if (loadedPage && !failure) pageVersion.value++
  if (!failure) pageFromCache.value = fromCache
  if (firstPage && !failure) {
    firstPage = false
    if (fromCache) void reconnectAfterSlowStart()
  }
  loadedPage = false
  forgetOthers(to)
  if (signOutAfterNavigation) {
    signOutAfterNavigation = false
    forgetAppState()
  }
})
