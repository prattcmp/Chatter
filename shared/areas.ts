/**
 * The app's areas: the tabs at the top of the window, or at the bottom of a
 * phone. Each one owns the pages under its path; Settings and the sign-in
 * pages belong to none.
 */
export type AreaId = 'messages' | 'email' | 'calendar'

export type AreaPaths = {
  id: AreaId
  /** Where the tab goes the first time. */
  root: string
}

/** Whether `path` is `root` or a page under it. */
const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`)

/** The area a page belongs to, if any. `path` can have a query and #fragment. */
export function areaAt<Area extends AreaPaths>(areas: readonly Area[], path: string) {
  const bare = path.replace(/[?#].*$/, '')
  return areas.find((area) => isUnder(bare, area.root)) ?? null
}

/** The number on a tab ("3", "99+"), or null for none. */
export function badgeLabel(count: number) {
  if (count <= 0) return null
  return count > 99 ? '99+' : String(count)
}
