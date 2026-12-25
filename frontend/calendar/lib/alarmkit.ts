/**
 * Real system alarms on iOS 26 and later, through the app's own AlarmKit
 * plugin (mobile/ios/App/App/AlarmKitPlugin.swift). They ring like the Clock
 * app's alarms, through Silent mode and Focus, with the alarm's tone and a
 * Snooze button, even when the app is closed.
 *
 * Elsewhere (browsers, older iOS) `available` is false, and lib/alarms.ts
 * uses notifications instead.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'

export type AlarmKitAuthorization = 'notDetermined' | 'authorized' | 'denied' | 'unavailable'

export interface AlarmKitStatus {
  available: boolean
  authorization: AlarmKitAuthorization
}

/** One alarm as the plugin takes it: times in milliseconds since 1970. */
export interface NativeAlarm {
  at: number
  start: number
  title: string
  sound: string
  volume: string
  escalates: boolean
  /** Minutes; 0 for "until it starts", -1 for no Snooze button. */
  snooze: number
}

interface AlarmKitPlugin {
  status(): Promise<AlarmKitStatus>
  requestAuthorization(): Promise<AlarmKitStatus>
  sync(options: { alarms: NativeAlarm[] }): Promise<{ scheduled: number }>
}

const plugin = registerPlugin<AlarmKitPlugin>('AlarmKit')
const unavailable: AlarmKitStatus = { available: false, authorization: 'unavailable' }

export async function alarmKitStatus(): Promise<AlarmKitStatus> {
  if (Capacitor.getPlatform() !== 'ios') return unavailable
  try {
    return await plugin.status()
  } catch {
    // An app built before the plugin was added.
    return unavailable
  }
}

export async function requestAlarmKit(): Promise<AlarmKitStatus> {
  if (Capacitor.getPlatform() !== 'ios') return unavailable
  try {
    return await plugin.requestAuthorization()
  } catch {
    return unavailable
  }
}

/** Makes the system's alarms match `alarms` (the whole plan; [] removes them all). */
export function syncAlarmKit(alarms: NativeAlarm[]) {
  return plugin.sync({ alarms })
}
