/**
 * How the calendar looks on this device (Settings → Calendar → General), kept in
 * localStorage: week numbers, weekends, a second time zone and the alarm
 * countdown.
 */
import { reactive, watch } from 'vue'

const KEY = 'calendar.prefs'

interface Prefs {
  weekNumbers: boolean
  hideWeekends: boolean
  /** An extra time zone beside the hours in the week and day views. */
  secondZone: string | null
  /** Show a countdown in the app for the 15 minutes before each alarm. */
  countdown: boolean
}

function load(): Prefs {
  try {
    return {
      weekNumbers: false,
      hideWeekends: false,
      secondZone: null,
      countdown: true,
      ...JSON.parse(localStorage.getItem(KEY) ?? '{}'),
    }
  } catch {
    return { weekNumbers: false, hideWeekends: false, secondZone: null, countdown: true }
  }
}

export const prefs = reactive<Prefs>(load())

watch(prefs, (value) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(value))
  } catch {
    // Not remembered; fine.
  }
})

/** Saturday and Sunday. */
export const isWeekend = (weekday: number) => weekday === 6 || weekday === 7
