/**
 * The theme setting on this device: "system" follows the OS, "light" and
 * "dark" are picked by hand. public/theme.js applies it before the page
 * paints; this keeps it afterwards, for the header toggle and Settings →
 * Appearance alike, so the two always show the same.
 *
 * Light and Dark are saved in the app_theme cookie for a year and in
 * localStorage (the iOS app's origin keeps no cookies). System clears both.
 * In the iOS app the native window is told too (see syncNativeTheme).
 */
import { readonly, ref } from 'vue'
import { syncNativeTheme } from '~/lib/native'

export type Theme = 'system' | 'light' | 'dark'

export const THEMES: Theme[] = ['system', 'light', 'dark']
export const THEME_LABELS: Record<Theme, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
}

const KEY = 'app_theme'
const ONE_YEAR = 60 * 60 * 24 * 365

/** What theme.js applied before the page painted. */
function applied(): Theme {
  const value = document.documentElement.getAttribute('data-theme')
  return value === 'light' || value === 'dark' ? value : 'system'
}

const current = ref<Theme>(applied())

/** The current setting. */
export const theme = readonly(current)

/** Changes the theme now and keeps it on this device. */
export function setTheme(value: Theme) {
  current.value = value
  document.documentElement.setAttribute('data-theme', value)
  document.cookie =
    value === 'system'
      ? `${KEY}=; path=/; max-age=0; samesite=lax`
      : `${KEY}=${value}; path=/; max-age=${ONE_YEAR}; samesite=lax`
  try {
    if (value === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, value)
  } catch {
    // Storage unavailable: the cookie still works on the website.
  }
  document
    .querySelector('meta[name="color-scheme"]')
    ?.setAttribute('content', value === 'system' ? 'light dark' : value)
  // In the iOS app, the window around the page follows too.
  syncNativeTheme(value)
}
