/** What every sidebar item shares; each kind below adds its height. */
const sidebarBase =
  'flex items-center gap-2.5 rounded-ui px-2.5 text-sm font-medium whitespace-nowrap text-muted transition-[background-color,color] duration-150 hover:text-ink focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none aria-[current=page]:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] aria-[current=page]:text-ink'

/** Navigation links that highlight when `aria-current="page"` (see NavLink). */
export const nav = {
  // Underlined tab in the app's top sub-navigation.
  tab: 'relative inline-flex h-full items-center gap-[7px] text-sm font-medium text-muted hover:text-ink aria-[current=page]:text-ink aria-[current=page]:after:absolute aria-[current=page]:after:inset-x-0 aria-[current=page]:after:-bottom-px aria-[current=page]:after:h-0.5 aria-[current=page]:after:bg-ink',
  // The tabs between Messages, Email and Calendar (components/area_tabs.vue):
  // in the header, and along the bottom of a phone, above the home indicator.
  topTabs: 'flex h-full items-stretch gap-6 max-[720px]:hidden print:hidden',
  bottomTabs:
    'fixed inset-x-0 bottom-0 z-10 flex h-(--tabs-space) border-t border-line bg-card pb-[env(safe-area-inset-bottom)] select-none keyboard-open:hidden min-[721px]:hidden print:hidden',
  bottomTab:
    'flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-px-11 leading-none font-medium text-muted transition-colors duration-150 focus-visible:shadow-[inset_0_0_0_3px_var(--ring)] focus-visible:outline-none aria-[current=page]:text-(--btn)',
  badge:
    'inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-btn px-1 text-px-10 leading-none font-semibold text-btn-fg tabular-nums',
  // Item in the settings sidebar.
  sidebarItem: `${sidebarBase} h-10 compact:h-9`,
  // Folder, mailbox or label in the email sidebar. On a phone, 44px tall in both
  // spacings, and never squeezed to fit a long list, so the right one is easy to
  // press: the list scrolls instead.
  folderItem: `${sidebarBase} h-10 shrink-0 min-[721px]:compact:h-9 min-[721px]:compact:shrink max-[720px]:h-11`,
  // Chat in the list of chats.
  chatItem: `${sidebarBase} py-2.5 compact:py-1`,
}
