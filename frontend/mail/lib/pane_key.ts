import type { RouteLocationNormalizedLoaded } from 'vue-router'

/**
 * When the pane starts over. A message starts over for each message; the
 * composer doesn't when its new draft gets an id (the address changes from
 * /compose to /compose/12 while you type) and follows a new draft itself.
 */
export function paneKey(route: RouteLocationNormalizedLoaded) {
  const name = String(route.name ?? '')
  if (name.includes('compose')) return 'compose'
  return route.fullPath
}
