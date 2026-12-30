type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'quietDanger'
type ButtonSize = 'md' | 'sm'

const buttonBase =
  'relative inline-flex cursor-pointer items-center justify-center gap-[7px] rounded-ui border font-medium whitespace-nowrap transition-[opacity,background-color,border-color,color,scale] duration-150 focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none active:not-disabled:scale-96 disabled:cursor-default'

// Each variant sets its own border color (the base only sets the width).
const buttonVariants: Record<ButtonVariant, string> = {
  primary: 'border-transparent bg-btn text-btn-fg hover:opacity-88',
  secondary: 'border-line-2 bg-card text-ink hover:bg-paper',
  ghost: 'border-transparent text-ink hover:text-muted',
  danger: 'border-transparent bg-danger text-white hover:opacity-88',
  quietDanger: 'border-transparent text-danger hover:opacity-75',
}

const buttonSizes: Record<ButtonSize, string> = {
  md: 'h-[38px] px-[15px] text-sm',
  // The ::after extends the hit area to 40px tall without growing the visual.
  sm: 'h-[34px] px-3 text-px-13.5 after:absolute after:inset-x-0 after:-inset-y-[3px]',
}

/** Classes for a button (or a link styled as one). */
export function button({
  variant = 'primary',
  size = 'md',
  block = false,
}: { variant?: ButtonVariant; size?: ButtonSize; block?: boolean } = {}) {
  return [buttonBase, buttonVariants[variant], buttonSizes[size], block && 'w-full']
    .filter(Boolean)
    .join(' ')
}

/** Square icon-only button, e.g. the theme toggle. */
export const iconButton =
  // The ::after extends the hit area to 40px without growing the visual.
  'relative inline-grid size-9 cursor-pointer place-items-center rounded-ui border border-line text-muted transition-[background-color,color,border-color,scale] duration-150 after:absolute after:-inset-0.5 hover:border-line-2 hover:bg-card hover:text-ink active:scale-96 *:[grid-area:1/1]'

/**
 * Opens the list at the side: the chats, folders or calendars, a drawer on a
 * phone. Bigger and darker than the other icon buttons, as it's the way to
 * everything else in its tab.
 */
export const drawerButton =
  'relative inline-grid size-11 shrink-0 cursor-pointer place-items-center rounded-ui border border-line-2 bg-[color-mix(in_oklab,var(--ink)_6%,var(--card))] text-ink transition-[background-color,border-color,scale] duration-150 hover:bg-[color-mix(in_oklab,var(--ink)_10%,var(--card))] focus-visible:shadow-[0_0_0_3px_var(--ring)] focus-visible:outline-none active:scale-96 *:[grid-area:1/1]'

/** A row in a dropdown menu (mail/components/dropdown_menu.vue). */
export const menuItem =
  'flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left compact:py-2 text-ink hover:bg-paper focus-visible:bg-paper focus-visible:outline-none disabled:cursor-default disabled:opacity-50'
