/**
 * The app's tabs (see shared/areas.ts): what each is called, where it was
 * last, and how many new things it has. Coming back to a tab opens the page
 * you left it on. That's kept in memory only: a chat's id shouldn't be stored
 * in the clear. The chat to reopen after a fresh start is kept sealed instead
 * (composables/use_chat.ts).
 */
import { reactive, watch, type Component } from 'vue'
import type { Router } from 'vue-router'
import { CalendarDays, Mail, MessagesSquare } from '@lucide/vue'
import { areaAt, type AreaId, type AreaPaths } from '@shared/areas'
import { appState } from '~/lib/app_state'

export type Area = AreaPaths & { label: string; icon: Component }

/** In the order they're shown. With only one, there are no tabs. */
export const areas: Area[] = [
  { id: 'messages', label: 'Messages', root: '/chats', icon: MessagesSquare },
  { id: 'email', label: 'Email', root: '/mail', icon: Mail },
  { id: 'calendar', label: 'Calendar', root: '/calendar', icon: CalendarDays },
]

const lastPlace = reactive<Partial<Record<AreaId, string>>>({})
const badges = reactive<Partial<Record<AreaId, number>>>({})
const reselected = reactive<Partial<Record<AreaId, () => void>>>({})

/** Where an area's tab leads: the page it was left on, or its first one. */
export const placeOf = (area: Area) => lastPlace[area.id] ?? area.root

/** The page an area was left on, if it was open since signing in. */
export const lastPlaceOf = (id: AreaId) => lastPlace[id] ?? null

/** How many new things an area has, for its tab. */
export const badgeOf = (area: Area) => badges[area.id] ?? 0

export function setBadge(id: AreaId, count: number) {
  badges[id] = count
}

/**
 * What picking the tab you're already on does, set by that area's layout
 * while it's on screen (the chat list opens, say). Returns how to undo it.
 */
export function onReselect(id: AreaId, action: () => void) {
  reselected[id] = action
  return () => {
    if (reselected[id] === action) delete reselected[id]
  }
}

export const reselect = (area: Area) => reselected[area.id]?.()

/** Makes an area's tab lead to `place`, unless it was left on a page of its own. */
export function suggestPlace(id: AreaId, place: string) {
  const area = areas.find((one) => one.id === id)!
  if (placeOf(area) === area.root) lastPlace[id] = place
}

/** Follows the router, so each tab can go back to where it was. */
export function trackAreas(router: Router) {
  router.afterEach((to, _from, failure) => {
    const area = failure ? null : areaAt(areas, to.path)
    if (area) lastPlace[area.id] = to.fullPath
  })
  // Whoever signs in next starts afresh.
  watch(
    () => appState.user?.id,
    () => {
      for (const area of areas) {
        delete lastPlace[area.id]
        delete badges[area.id]
      }
    }
  )
}
