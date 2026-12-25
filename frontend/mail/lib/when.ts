/**
 * Times to snooze until or send at, as other mail apps offer them: later
 * today, tomorrow morning, the weekend, next week, or a time you pick.
 */

export type WhenChoice = { key: string; label: string; at: Date }

const MORNING = 8

function atHour(day: Date, hour: number) {
  const date = new Date(day)
  date.setHours(hour, 0, 0, 0)
  return date
}

function addDays(day: Date, days: number) {
  const date = new Date(day)
  date.setDate(date.getDate() + days)
  return date
}

/** The usual choices from `now` (choices already past, or doubling up, are left out). */
export function whenChoices(purpose: 'snooze' | 'send', now = new Date()): WhenChoice[] {
  const choices: WhenChoice[] = []
  const later = new Date(now.getTime() + 3 * 60 * 60 * 1000)
  later.setMinutes(0, 0, 0)
  if (later.getDate() === now.getDate() && later.getHours() <= 20) {
    choices.push({ key: 'later', label: 'Later today', at: later })
  }
  if (purpose === 'send' && now.getHours() < 12) {
    choices.push({ key: 'afternoon', label: 'This afternoon', at: atHour(now, 13) })
  }
  choices.push({ key: 'tomorrow', label: 'Tomorrow morning', at: atHour(addDays(now, 1), MORNING) })
  if (purpose === 'send') {
    choices.push({
      key: 'tomorrow-afternoon',
      label: 'Tomorrow afternoon',
      at: atHour(addDays(now, 1), 13),
    })
  }
  const day = now.getDay()
  if (purpose === 'snooze' && day >= 1 && day <= 4) {
    choices.push({
      key: 'weekend',
      label: 'This weekend',
      at: atHour(addDays(now, 6 - day), MORNING),
    })
  }
  const toMonday = (8 - day) % 7 || 7
  if (toMonday > 1) {
    choices.push({ key: 'week', label: 'Next week', at: atHour(addDays(now, toMonday), MORNING) })
  }
  return choices.filter((choice) => choice.at.getTime() > now.getTime() + 60_000)
}

/** "Tue 8:00 AM", "Tomorrow, 8:00 AM", "Mar 3, 8:00 AM". */
export function whenLabel(iso: string | Date, now = new Date()) {
  const date = typeof iso === 'string' ? new Date(iso) : iso
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (date.toDateString() === now.toDateString()) return `Today, ${time}`
  if (date.toDateString() === addDays(now, 1).toDateString()) return `Tomorrow, ${time}`
  const days = (date.getTime() - now.getTime()) / 86_400_000
  if (days > 0 && days < 6) {
    return `${date.toLocaleDateString([], { weekday: 'short' })} ${time}`
  }
  const sameYear = date.getFullYear() === now.getFullYear()
  return `${date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })}, ${time}`
}

/** For an <input type="datetime-local">: local time, to the minute. */
export function toLocalInput(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}
