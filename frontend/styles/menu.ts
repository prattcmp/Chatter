/** Popover menus and segmented controls. */
export const menu = {
  panel:
    'absolute top-full right-0 z-50 mt-2 w-52 origin-top-right rounded-ui border border-line bg-card p-1 shadow-[0_8px_24px_-8px_rgba(0,0,0,0.18)]',
  item: 'flex h-10 compact:h-9 w-full cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 text-left text-sm font-medium text-ink-2 transition-colors duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] hover:text-ink focus-visible:bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] focus-visible:text-ink focus-visible:outline-none',
  // A row of options where one is picked (the calendar's view switcher).
  segmented: 'inline-flex h-9 items-center gap-0.5 rounded-ui border border-line-2 bg-card p-0.5',
  segment:
    'inline-flex h-full cursor-pointer items-center rounded-[6px] px-3 text-px-13.5 font-medium text-muted transition-[background-color,color] duration-150 hover:text-ink focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none aria-pressed:bg-[color-mix(in_oklab,var(--ink)_7%,var(--card))] aria-pressed:text-ink',
}
