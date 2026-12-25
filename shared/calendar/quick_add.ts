/**
 * Quick add: an event from one line of text, the way people say it.
 *
 *   "Lunch with Sam tomorrow at noon"
 *   "Dentist Friday 3:30pm for 45 min at Main Street Dental"
 *   "Team offsite Mar 3-5"            (all day, three days)
 *   "Gym every Monday 7am"            (repeats)
 *
 * What it understands is taken out of the text; the rest is the title.
 */
import { DateTime } from 'luxon'

export interface QuickAdd {
  title: string
  start: DateTime
  end: DateTime
  allDay: boolean
  location: string | null
  /** e.g. "FREQ=WEEKLY;BYDAY=MO" for "every Monday". */
  rrule: string | null
}

const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const WD_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const weekdayRe =
  '(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)'
const monthRe =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const timeRe = '(noon|midnight|\\d{1,2}(?::\\d{2})?\\s*(?:am|pm|a|p)?)'

const weekdayIndex = (word: string) => WEEKDAYS.findIndex((d) => d.startsWith(word.slice(0, 3)))
const monthIndex = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1

/** A time of day as minutes, or null. `hintPm`: a bare "3" means 3 PM. */
function readTime(text: string, hintPm = false): number | null {
  const t = text.trim().toLowerCase()
  if (t === 'noon') return 12 * 60
  if (t === 'midnight') return 0
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/)
  if (!m) return null
  let hour = Number(m[1])
  const minute = Number(m[2] ?? 0)
  if (hour > 23 || minute > 59) return null
  const suffix = m[3]?.[0]
  if (suffix === 'p' && hour < 12) hour += 12
  if (suffix === 'a' && hour === 12) hour = 0
  // "at 3" means 3 PM; "at 9" means 9 AM (between 7 and 11 reads as morning).
  if (!suffix && !m[2] && hour >= 1 && hour <= 6) hour += 12
  if (!suffix && hintPm && hour < 12) hour += 12
  return hour * 60 + minute
}

export function parseQuickAdd(input: string, now: DateTime, defaultMinutes = 60): QuickAdd {
  let text = ` ${input.trim()} `
  const take = (re: RegExp) => {
    const match = text.match(re)
    if (match) text = text.replace(match[0], ' ')
    return match
  }

  let day: DateTime | null = null
  let lastDay: DateTime | null = null
  let startMin: number | null = null
  let endMin: number | null = null
  let duration: number | null = null
  let allDay = false
  let rrule: string | null = null
  const today = now.startOf('day')

  // Repeats: "every day", "daily", "every weekday", "every monday", "weekly".
  let m = take(new RegExp(`\\s(?:every|each)\\s+${weekdayRe}s?(?=\\s)`, 'i'))
  if (m) {
    const index = weekdayIndex(m[1].toLowerCase())
    rrule = `FREQ=WEEKLY;BYDAY=${WD_CODES[index]}`
    day = today.plus({ days: (index + 1 - today.weekday + 7) % 7 })
  } else if (take(/\s(?:every\s+weekday|on\s+weekdays|weekdays)(?=\s)/i)) {
    rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'
  } else if (take(/\s(?:every\s+day|daily)(?=\s)/i)) {
    rrule = 'FREQ=DAILY'
  } else if (take(/\s(?:every\s+week|weekly)(?=\s)/i)) {
    rrule = 'WEEKLY'
  } else if (take(/\s(?:every\s+month|monthly)(?=\s)/i)) {
    rrule = 'MONTHLY'
  } else if (take(/\s(?:every\s+year|yearly|annually)(?=\s)/i)) {
    rrule = 'YEARLY'
  }

  if (take(/\s(?:all[\s-]day)(?=\s)/i)) allDay = true

  // Days: "today", "tomorrow", "next friday", "on fri", "Mar 3", "3 March",
  // "3/14", "2027-03-14", and ranges "Mar 3-5".
  if (take(/\s(?:today)(?=\s)/i)) day = today
  else if (take(/\s(?:tomorrow|tmrw|tmr)(?=\s)/i)) day = today.plus({ days: 1 })
  else if (take(/\s(?:day after tomorrow)(?=\s)/i)) day = today.plus({ days: 2 })
  if (!day) {
    m = take(new RegExp(`\\s(?:on\\s+)?(next\\s+|this\\s+)?${weekdayRe}(?=\\s)`, 'i'))
    if (m) {
      const index = weekdayIndex(m[2].toLowerCase())
      let ahead = (index + 1 - today.weekday + 7) % 7
      if (m[1]?.trim().toLowerCase() === 'next' && ahead === 0) ahead = 7
      else if (m[1]?.trim().toLowerCase() === 'next') ahead += ahead < 7 ? 0 : 0
      day = today.plus({ days: ahead })
    }
  }
  const pickYear = (month: number, date: number) => {
    let candidate = DateTime.fromObject({ year: today.year, month, day: date }, { zone: now.zone })
    if (candidate.isValid && candidate < today.minus({ days: 1 }))
      candidate = candidate.plus({ years: 1 })
    return candidate.isValid ? candidate : null
  }
  if (!day) {
    m = take(
      new RegExp(
        `\\s(?:on\\s+)?${monthRe}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|–|to)\\s*(\\d{1,2}))?(?:,?\\s+(\\d{4}))?(?=\\s)`,
        'i'
      )
    )
    if (m) {
      const month = monthIndex(m[1].toLowerCase())
      day = m[4]
        ? DateTime.fromObject({ year: Number(m[4]), month, day: Number(m[2]) }, { zone: now.zone })
        : pickYear(month, Number(m[2]))
      if (day && m[3]) lastDay = day.set({ day: Number(m[3]) })
    }
  }
  if (!day) {
    m = take(
      new RegExp(
        `\\s(?:on\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${monthRe}(?:\\s+(\\d{4}))?(?=\\s)`,
        'i'
      )
    )
    if (m) {
      const month = monthIndex(m[2].toLowerCase())
      day = m[3]
        ? DateTime.fromObject({ year: Number(m[3]), month, day: Number(m[1]) }, { zone: now.zone })
        : pickYear(month, Number(m[1]))
    }
  }
  if (!day) {
    m = take(/\s(?:on\s+)?(\d{4})-(\d{2})-(\d{2})(?=\s)/)
    if (m) day = DateTime.fromObject({ year: +m[1], month: +m[2], day: +m[3] }, { zone: now.zone })
  }
  if (!day) {
    m = take(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/)
    if (m) {
      const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null
      day = year
        ? DateTime.fromObject({ year, month: +m[1], day: +m[2] }, { zone: now.zone })
        : pickYear(+m[1], +m[2])
    }
  }
  if (day && !day.isValid) day = null

  // Times: "3-4pm", "from 3pm to 5pm", "at 3:30pm", "15:00", "noon".
  m = take(
    new RegExp(
      `\\s(?:from\\s+|at\\s+|@\\s*)?${timeRe}\\s*(?:-|–|to|until)\\s*${timeRe}(?=\\s)`,
      'i'
    )
  )
  if (m) {
    const endHasPm = /p/i.test(m[2])
    startMin = readTime(m[1], endHasPm && !/a/i.test(m[1]))
    endMin = readTime(m[2])
  }
  if (startMin === null) {
    m =
      take(new RegExp(`\\s(?:at|@)\\s*${timeRe}(?=\\s)`, 'i')) ??
      take(/\s(noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)|\d{1,2}:\d{2})(?=\s)/i)
    if (m) startMin = readTime(m[1])
  }
  if (take(/\s(?:tonight)(?=\s)/i)) {
    day ??= today
    startMin ??= 19 * 60
  }

  // Length: "for 2 hours", "for 30 min", "for 1.5h".
  m = take(/\sfor\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hours?|m|min|mins|minutes?)(?=\s)/i)
  if (m) duration = Math.round(Number(m[1]) * (m[2].toLowerCase().startsWith('h') ? 60 : 1))

  // A place: "at <Place>" or "in <Place>" with a capital letter, at the end.
  let location: string | null = null
  m = text.match(/\s(?:at|in)\s+([A-Z0-9][^]*?)\s*$/)
  if (m && m[1].trim().length > 1) {
    location = m[1].trim()
    text = text.slice(0, m.index)
  }

  const title =
    text
      .replace(/\s+/g, ' ')
      .replace(/\s+(on|at|from|for|in)$/i, '')
      .trim() || 'New event'

  // Monthly/yearly/weekly without a day: on the chosen (or first) day.
  const base =
    day ??
    (startMin !== null && startMin <= now.hour * 60 + now.minute && !rrule
      ? today.plus({ days: 1 })
      : today)
  if (rrule === 'WEEKLY') rrule = `FREQ=WEEKLY;BYDAY=${WD_CODES[base.weekday - 1]}`
  else if (rrule === 'MONTHLY') rrule = `FREQ=MONTHLY;BYMONTHDAY=${base.day}`
  else if (rrule === 'YEARLY') rrule = 'FREQ=YEARLY'

  if (startMin === null && (allDay || day || lastDay || rrule)) {
    allDay = true
  }
  if (allDay || startMin === null) {
    if (startMin === null && !day && !rrule && !allDay) {
      // Nothing said about when: the next half hour, today.
      const next = now.plus({ minutes: 30 })
      const start = next.set({ minute: next.minute < 30 ? 0 : 30, second: 0, millisecond: 0 })
      return {
        title,
        start,
        end: start.plus({ minutes: duration ?? defaultMinutes }),
        allDay: false,
        location,
        rrule,
      }
    }
    const first = base.startOf('day')
    const last = (lastDay && lastDay >= first ? lastDay : first).startOf('day')
    return { title, start: first, end: last.plus({ days: 1 }), allDay: true, location, rrule }
  }
  const start = base.startOf('day').plus({ minutes: startMin })
  let end =
    endMin !== null
      ? base.startOf('day').plus({ minutes: endMin })
      : start.plus({ minutes: duration ?? defaultMinutes })
  if (end <= start) end = end.plus({ days: 1 })
  return { title, start, end, allDay: false, location, rrule }
}
