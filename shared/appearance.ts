/**
 * Appearance settings besides the theme and text size, all kept on each
 * device like those two (frontend/lib/appearance.ts). Each has a few fixed
 * values; the first is the default.
 *
 * Here (not in frontend/) so unit tests can reach it.
 */

export const APPEARANCE = {
  /** Animations and transitions. "system" follows the device's Reduce Motion. */
  motion: ['system', 'reduce'],
  /** Stronger secondary text and borders. "system" follows Increase Contrast. */
  contrast: ['system', 'more'],
  /** Spacing in lists, menus and emails. "compact" is the tighter of the two. */
  density: ['comfortable', 'compact'],
  /** Lato (the app's own) or the device's font (San Francisco, Segoe UI, Roboto). */
  font: ['lato', 'system'],
  /** How times show: the language's usual clock, or always 12- or 24-hour. */
  clock: ['auto', '12', '24'],
  /**
   * Each message's options button (…). "hide": only on hover; on a touch
   * screen, tapping the message opens its options instead.
   */
  options: ['show', 'hide'],
} as const

export type AppearanceName = keyof typeof APPEARANCE
export type AppearanceValue<Name extends AppearanceName> = (typeof APPEARANCE)[Name][number]
export type Appearance = { [Name in AppearanceName]: AppearanceValue<Name> }

export const APPEARANCE_NAMES = Object.keys(APPEARANCE) as AppearanceName[]

/** Where each is kept: localStorage, like the theme in the iOS app. */
export const appearanceKey = (name: AppearanceName) => `app_${name}`

export const defaultAppearance = (name: AppearanceName) => APPEARANCE[name][0]

/** A saved value if it's one of the setting's values, otherwise the default. */
export function normalizeAppearance<Name extends AppearanceName>(
  name: Name,
  value: unknown
): AppearanceValue<Name> {
  const values: readonly string[] = APPEARANCE[name]
  return (
    typeof value === 'string' && values.includes(value) ? value : defaultAppearance(name)
  ) as AppearanceValue<Name>
}

/** The Intl hourCycle for a clock setting (undefined: the language decides). */
export function hourCycleFor(clock: AppearanceValue<'clock'>): 'h12' | 'h23' | undefined {
  if (clock === '12') return 'h12'
  if (clock === '24') return 'h23'
  return undefined
}
