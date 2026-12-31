/**
 * The root component: the current page inside the layouts it asks for
 * (`defineOptions({ layout })`, one layout or a list, outermost first), or
 * the offline/error page when it couldn't load. Layouts of the same kind
 * stay mounted between pages, so the chat layout keeps its connection and
 * keys while you move between chats.
 */
import {
  cloneVNode,
  defineAsyncComponent,
  defineComponent,
  h,
  markRaw,
  onBeforeUnmount,
  ref,
  shallowReactive,
  watch,
  type Component,
  type VNode,
} from 'vue'
import { RouterView, type RouteLocationNormalizedLoaded } from 'vue-router'
import { desktop } from '~/lib/desktop'
import { loading, pageFailure, pageVersion } from '~/router'

/**
 * Loaded when needed, like every page (the pages' layouts link back into
 * the router, so importing them here up front would be circular). The
 * offline copy (service worker, or the iOS app's bundle) has them all.
 */
const FAILURE_PAGES: Record<NonNullable<typeof pageFailure.value>, () => Promise<Component>> = {
  offline: () => import('~/pages/errors/offline.vue').then((m) => m.default),
  not_found: () => import('~/pages/errors/not_found.vue').then((m) => m.default),
  server_error: () => import('~/pages/errors/server_error.vue').then((m) => m.default),
}
const loaded = shallowReactive<Partial<Record<keyof typeof FAILURE_PAGES, Component>>>({})

type WithLayout = Component & { layout?: Component | Component[] }

function inLayouts(page: VNode, component: WithLayout | undefined) {
  const layout = component?.layout
  const layouts = Array.isArray(layout) ? layout : layout ? [layout] : []
  return layouts.reduceRight<VNode>(
    (child, outer) => h(outer, null, { default: () => child }),
    page
  )
}

/** Shows only when loading takes long enough to notice. */
const ProgressBar = defineComponent({
  name: 'ProgressBar',
  setup() {
    const visible = ref(false)
    let timer: ReturnType<typeof setTimeout> | undefined
    watch(loading, (now) => {
      clearTimeout(timer)
      if (now) timer = setTimeout(() => (visible.value = true), 250)
      else visible.value = false
    })
    onBeforeUnmount(() => clearTimeout(timer))
    return () =>
      visible.value
        ? h('div', {
            'role': 'progressbar',
            'aria-label': 'Loading',
            'class':
              'fixed inset-x-0 top-0 z-50 h-0.5 origin-left animate-pulse bg-[#6A8CFF] pt-[env(safe-area-inset-top)]',
          })
        : null
  },
})

/** Only the desktop app has it, so only there is it loaded. */
const UpdateBanner = desktop
  ? defineAsyncComponent(() => import('~/components/update_banner.vue'))
  : null

export default defineComponent({
  name: 'AppShell',
  setup() {
    return () => [
      h(ProgressBar),
      UpdateBanner && h(UpdateBanner),
      h(RouterView, null, {
        default: ({
          Component: page,
          route,
        }: {
          Component?: VNode
          route: RouteLocationNormalizedLoaded
        }) => {
          const failure = pageFailure.value
          if (failure) {
            const component = loaded[failure] as WithLayout | undefined
            if (!component) {
              void FAILURE_PAGES[failure]().then((c) => (loaded[failure] = markRaw(c)))
              return null
            }
            return inLayouts(h(component), component)
          }
          if (!page) return null
          // The outermost page: a page with pages inside it shows them itself.
          const record = route.matched[0]
          const fresh = cloneVNode(page, { key: pageVersion.value })
          return inLayouts(fresh, record?.components?.default as WithLayout | undefined)
        },
      }),
    ]
  },
})
