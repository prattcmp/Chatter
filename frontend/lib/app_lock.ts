/**
 * The iOS app's Face ID lock, through its own plugin (AppLockPlugin in
 * mobile/ios/App/App/CapacitorView.swift). With it on, the app covers the
 * chats when it opens, and after 5 minutes away, until Face ID (or the
 * iPhone's passcode) unlocks it.
 *
 * It never signs anyone in: it only locks a session that stays signed in
 * ("Keep me signed in"), and turns off whenever the app finds itself signed
 * out (see refreshAppState) or logs out. Unavailable in browsers and in app
 * versions without the plugin.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

export type Biometry = 'faceID' | 'touchID' | 'opticID' | 'none'

export type AppLockStatus = {
  /** Whether the iPhone can check it's its owner (it needs a passcode). */
  available: boolean
  /** What it checks with first; the passcode is the fallback. */
  biometry: Biometry
  on: boolean
}

const AppLock = registerPlugin<{
  status(): Promise<AppLockStatus>
  /** Asks for Face ID first. `on` stays false if that was dismissed. */
  turnOn(): Promise<{ on: boolean }>
  turnOff(): Promise<void>
}>('AppLock')

const hasAppLock = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AppLock')

const OFF: AppLockStatus = { available: false, biometry: 'none', on: false }

/** "Face ID", "Touch ID" or "Optic ID"; the passcode on an iPhone with none. */
export function biometryName(biometry: Biometry) {
  return biometry === 'faceID'
    ? 'Face ID'
    : biometry === 'touchID'
      ? 'Touch ID'
      : biometry === 'opticID'
        ? 'Optic ID'
        : 'Passcode'
}

export const appLock = {
  status: async (): Promise<AppLockStatus> =>
    hasAppLock() ? AppLock.status().catch(() => OFF) : OFF,
  turnOn: async () => {
    if (!hasAppLock()) return false
    const { on } = await AppLock.turnOn()
    return on
  },
  /** Never fails: signing out must not wait on it. */
  turnOff: async () => {
    if (hasAppLock()) await AppLock.turnOff().catch(() => undefined)
  },
}
