/**
 * Where this copy of the app runs: the website, the phone app (mobile/) or
 * the desktop app (desktop/).
 */
import { Capacitor } from '@capacitor/core'
import { desktop } from '~/lib/desktop'

export type Platform = 'web' | 'phone' | 'desktop'

export const platform: Platform = desktop
  ? 'desktop'
  : Capacitor.isNativePlatform()
    ? 'phone'
    : 'web'

/** What people call it. */
export const device = { web: 'browser', phone: 'phone', desktop: 'computer' }[platform]

/** Narrow screens show one column at a time (the folder list is a drawer). */
export const PHONE_QUERY = '(max-width: 720px)'
export const isPhoneWidth = () => window.matchMedia(PHONE_QUERY).matches

/**
 * Whether a message can open in a window of its own: a real one in the desktop
 * app, a browser window (a
 * tab on tablets). The phone app and phone-sized browsers can't, so
 * everything opens in place.
 */
export function canOpenWindows() {
  if (platform === 'phone') return false
  if (platform === 'desktop') return true
  return !(isPhoneWidth() && window.matchMedia('(pointer: coarse)').matches)
}
