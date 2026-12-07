/** Navigation links that highlight when `aria-current="page"` (see NavLink). */
export const nav = {
  // Underlined tab in the app's top sub-navigation.
  tab: 'relative inline-flex h-full items-center gap-[7px] text-sm font-medium text-muted hover:text-ink aria-[current=page]:text-ink aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-0 aria-[current=page]:after:-bottom-px aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-ink',
  // Item in the settings sidebar.
  sidebarItem:
    'flex h-9 items-center gap-2.5 rounded-ui px-2.5 text-sm font-medium whitespace-nowrap text-muted transition-[background-color,color] duration-150 hover:text-ink focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none aria-[current=page]:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] aria-[current=page]:text-ink',
}
