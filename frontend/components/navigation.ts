/**
 * `<Link>` and `<Form>` for named server routes, the way pages have always
 * used them (`<Link route="security.show">`, `<Form route="session.store"
 * v-slot="{ processing, errors }">`), now on the app's own router:
 *
 * - a Link goes to the page in the app, no page load;
 * - a Form sends its fields as JSON, shows field errors and toasts from the
 *   reply, and goes where the server says next (see JsonNavigationMiddleware).
 */
import { defineComponent, h, ref, type PropType, type SlotsType } from 'vue'
import { RouterLink } from 'vue-router'
import { hasHiddenCharacters, safeAppPath } from '@shared/safe_url'
import { isServerPage } from '@shared/server_pages'
import { client, urlFor } from '~/client'
import { appState, refreshAppState } from '~/lib/app_state'
import { showFlash } from '~/lib/flash'
import {
  API_ORIGIN,
  ApiError,
  OfflineError,
  request,
  UNREACHABLE,
  bundled,
  type FieldErrors,
} from '~/lib/http'
import { nextPageProps, router } from '~/router'

export type RouteName = Parameters<typeof urlFor>[0]
type Params = Record<string, string | number> | (string | number)[]
type Query = Record<string, string | number | undefined>

/** A route's URL, with its parameters and query string. */
export function routeUrl(route: RouteName, params?: Params, qs?: Query) {
  const path = (urlFor as (name: string, params?: Params) => string)(route, params)
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(qs ?? {})) {
    if (value !== undefined) query.set(key, String(value))
  }
  const search = query.toString()
  return search ? `${path}?${search}` : path
}

/**
 * The only other sites the server sends anyone to: the social sign-in
 * providers' authorization pages (see config/ally.ts).
 */
const SIGN_IN_ORIGINS = [
  'https://accounts.google.com',
  'https://login.microsoftonline.com',
  'https://www.facebook.com',
]

/**
 * Where it's safe to go: a path in the app, a sign-in provider, or this
 * server. Anything else (which the server never sends today) goes to the
 * chats rather than to another site.
 */
export function safeNext(next: string) {
  const path = safeAppPath(next)
  if (path) return path
  // Browsers drop tabs, line breaks and invisible characters from an
  // address, so "/\t/example.com" would open as "//example.com".
  if (hasHiddenCharacters(next)) return '/chats'
  try {
    const url = new URL(next)
    const allowed = [...SIGN_IN_ORIGINS, window.location.origin]
    if (API_ORIGIN) allowed.push(new URL(API_ORIGIN).origin)
    if (url.protocol === 'https:' && allowed.includes(url.origin)) return url.href
    if (url.origin === window.location.origin) return url.href
  } catch {
    // Not a URL at all.
  }
  return '/chats'
}

/**
 * Goes where the server said: another page in the app, the same page again
 * (to show its fresh data), a page the server itself shows (handing an
 * emailed sign-in to the desktop app, /auth/app-callback) or a sign-in
 * provider's page. The last two are page loads: the router doesn't have them.
 */
export async function goTo(target: string) {
  const next = safeNext(target)
  const leaves = !next.startsWith('/') || (!bundled && isServerPage(next.split(/[?#]/)[0]))
  if (leaves) {
    window.location.href = next
    return
  }
  const current = router.currentRoute.value.fullPath.replace(/#.*$/, '')
  if (next === current) await router.replace({ path: next, force: true })
  else await router.push(next)
}

export type SendResult =
  { ok: true; body: Record<string, unknown> } | { ok: false; errors: FieldErrors }

/**
 * Submits a form's data and follows the reply: toasts, the next page (with
 * any data for it), and on failure the field errors to show. Never throws.
 */
export async function send(method: string, url: string, data: unknown): Promise<SendResult> {
  try {
    const reply = await request(method, url, data)
    const { flash, ...body } = (reply.body ?? {}) as Record<string, unknown>
    showFlash(flash as never)
    if (Object.keys(body).length && reply.next) nextPageProps(body)
    /**
     * Signing in or out, a new name or number: every screen sees it. Signed
     * in, the next page may need the account, so it's fetched first; signed
     * out (or after a change), the current page leaves before it updates.
     */
    const refresh = () => refreshAppState().catch(() => undefined)
    const signedIn = !!appState.user
    if (!signedIn) await refresh()
    if (reply.next) await goTo(reply.next)
    if (signedIn) await refresh()
    return { ok: true, body }
  } catch (error) {
    if (error instanceof ApiError) {
      showFlash(error.body?.flash ?? (error.status === 422 ? null : { error: error.message }))
      if (error.status === 401) await goTo('/login')
      return { ok: false, errors: error.fields }
    }
    showFlash({ error: error instanceof OfflineError ? UNREACHABLE : String(error) })
    return { ok: false, errors: {} }
  }
}

export const Link = defineComponent({
  name: 'AppLink',
  inheritAttrs: false,
  props: {
    route: { type: String as PropType<RouteName>, required: false },
    params: { type: [Object, Array] as PropType<Params>, required: false },
    qs: { type: Object as PropType<Query>, required: false },
    href: { type: String, required: false },
  },
  setup(props, { attrs, slots }) {
    return () => {
      const to = props.href ?? (props.route ? routeUrl(props.route, props.params, props.qs) : null)
      if (to === null) throw new Error('Link needs a route or an href')
      return h(RouterLink, { ...attrs, to }, slots)
    }
  },
})

export const Form = defineComponent({
  name: 'AppForm',
  inheritAttrs: false,
  props: {
    route: { type: String as PropType<RouteName>, required: true },
    params: { type: [Object, Array] as PropType<Params>, required: false },
    /** Return false to hold the submission (e.g. to finish something first). */
    onBefore: { type: Function as PropType<() => boolean | void>, required: false },
  },
  emits: { success: (_body: Record<string, unknown>) => true },
  slots: Object as SlotsType<{ default: { processing: boolean; errors: FieldErrors } }>,
  setup(props, { attrs, slots, expose, emit }) {
    const element = ref<HTMLFormElement | null>(null)
    const processing = ref(false)
    const errors = ref<FieldErrors>({})

    async function submit() {
      if (processing.value || !element.value) return
      if (props.onBefore?.() === false) return

      const data: Record<string, FormDataEntryValue> = {}
      new FormData(element.value).forEach((value, key) => (data[key] = value))
      const { methods } = (
        client.getRoute as (name: string, args: { params?: Params }) => { methods: string[] }
      )(props.route, { params: props.params })
      const url = routeUrl(props.route, props.params)

      processing.value = true
      errors.value = {}
      try {
        const result = await send(methods[0], url, data)
        if (result.ok) emit('success', result.body)
        else errors.value = result.errors
      } finally {
        processing.value = false
      }
    }

    expose({ submit })

    return () =>
      h(
        'form',
        {
          ...attrs,
          // Where it posts, as a real form would (it still works without JS).
          action: routeUrl(props.route, props.params),
          method: 'post',
          ref: element,
          onSubmit: (event: Event) => {
            event.preventDefault()
            void submit()
          },
        },
        slots.default?.({ processing: processing.value, errors: errors.value })
      )
  },
})
