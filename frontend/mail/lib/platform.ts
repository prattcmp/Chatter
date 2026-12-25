/**
 * Where this copy of the app runs: the website, or the phone app (mobile/).
 */
import { Capacitor } from '@capacitor/core'

export type Platform = 'web' | 'phone'

export const platform: Platform = Capacitor.isNativePlatform() ? 'phone' : 'web'

/** What people call it. */
export const device = { web: 'browser', phone: 'phone' }[platform]

/** Narrow screens show one column at a time (the folder list is a drawer). */
export const PHONE_QUERY = '(max-width: 720px)'
export const isPhoneWidth = () => window.matchMedia(PHONE_QUERY).matches

/**
 * Whether a message can open in a window of its own: a browser window (a
 * tab on tablets). The phone app and phone-sized browsers can't, so
 * everything opens in place.
 */
export function canOpenWindows() {
  if (platform === 'phone') return false
  return !(isPhoneWidth() && window.matchMedia('(pointer: coarse)').matches)
}
