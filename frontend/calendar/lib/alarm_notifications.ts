/**
 * Alarms as notifications on this phone, where real alarms (lib/alarmkit.ts)
 * aren't available or allowed: iOS before 26, say. They play the alarm's
 * tone and have Snooze and Dismiss buttons.
 *
 * The app's own plugin (mobile/ios/App/App/AlarmNotificationsPlugin.swift):
 * it only ever touches the calendar's notifications, never the chats'.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'
import { soundFile, type AlarmSound, type AlarmVolume } from '@shared/calendar/alarms'

export type NotificationPermissionState = 'granted' | 'denied' | 'prompt'

/** One alarm as the plugin takes it. */
export interface AlarmNotification {
  id: string
  /** Milliseconds since 1970. */
  at: number
  title: string
  body: string
  /** The tone's file in the app, or null for the system's sound. */
  sound: string | null
  snoozable: boolean
  /** Comes back with a tap: the alarm, as text. */
  data: string
}

interface AlarmNotificationsPlugin {
  permission(): Promise<{ state: NotificationPermissionState }>
  requestPermission(): Promise<{ state: NotificationPermissionState }>
  /** Makes the calendar's waiting notifications match `alarms` ([] removes them all). */
  sync(options: { alarms: AlarmNotification[] }): Promise<void>
  /** One came while the app is open. */
  addListener(event: 'rang', listener: (e: { data: string }) => void): Promise<PluginListenerHandle>
  /** One was tapped, or a button on it was. */
  addListener(
    event: 'action',
    listener: (e: { action: 'open' | 'snooze' | 'dismiss'; data: string }) => void
  ): Promise<PluginListenerHandle>
}

export const alarmNotifications = registerPlugin<AlarmNotificationsPlugin>('AlarmNotifications')

/** False in app builds from before the Calendar tab. */
export const hasAlarmNotifications = () => Capacitor.isPluginAvailable('AlarmNotifications')

export const toneFile = (sound: AlarmSound, volume: AlarmVolume, escalates: boolean) =>
  soundFile(sound, volume, escalates)
