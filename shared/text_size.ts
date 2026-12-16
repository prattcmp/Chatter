/**
 * The text size setting: how much larger or smaller than normal the app's
 * text is, as a percentage. It's kept on each device, like the theme, so a
 * phone and a laptop can differ. The browser turns it into the --text-scale
 * CSS variable, which every font size is multiplied by (frontend/css/app.css).
 *
 * Here (not in frontend/) so unit tests can reach it.
 */

export const TEXT_SIZE = {
  /** Smallest, in percent. Below this the 11px labels get hard to read. */
  min: 80,
  /** Largest. Beyond it, the browser's own zoom also enlarges the layout to fit. */
  max: 150,
  /** Each press of A− or A+. */
  step: 10,
  normal: 100,
} as const

/** Where it's kept: localStorage, like the theme in the iOS app. */
export const TEXT_SIZE_KEY = 'app_text_size'

/**
 * A saved or requested size as one of the steps between min and max,
 * rounding to the nearest step. Anything that isn't a number (nothing
 * saved, a damaged value) is normal.
 */
export function normalizeTextSize(value: unknown): number {
  const raw = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return TEXT_SIZE.normal
  const { min, max, step } = TEXT_SIZE
  const snapped = min + Math.round((raw - min) / step) * step
  return Math.min(max, Math.max(min, snapped))
}

/** One step larger (1) or smaller (-1), stopping at the ends. */
export function stepTextSize(size: number, direction: 1 | -1): number {
  return normalizeTextSize(normalizeTextSize(size) + direction * TEXT_SIZE.step)
}

/** The CSS --text-scale for a size: 120 → "1.2". */
export function textScale(size: number): string {
  return String(normalizeTextSize(size) / 100)
}
