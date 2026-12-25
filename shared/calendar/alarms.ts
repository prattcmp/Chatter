/**
 * Alarms: every calendar has default alarm settings
 * (when to ring, which tone, how loud, snooze), and a whole event or series,
 * or one occurrence, can have its own. Settings belong to each account, so
 * people sharing a calendar keep their own alarms.
 *
 * Which settings an occurrence uses: its own, else its series' (or the whole
 * event's), else nothing; then each unset field comes from the calendar,
 * then from the defaults below. An occurrence's settings
 * replace its series' settings whole, not field by field.
 */

export const SOUNDS = [
  'system',
  'chime',
  'pulse',
  'rising',
  'digital',
  'softbell',
  'glow',
  'droplet',
] as const
export type AlarmSound = (typeof SOUNDS)[number]

export const SOUND_NAMES: Record<AlarmSound, string> = {
  system: 'System default',
  chime: 'Chime',
  pulse: 'Pulse',
  rising: 'Rising',
  digital: 'Digital',
  softbell: 'Soft bell (gentle)',
  glow: 'Glow (gentle)',
  droplet: 'Droplet (gentle)',
}

export const VOLUMES = ['soft', 'medium', 'full'] as const
export type AlarmVolume = (typeof VOLUMES)[number]

export const VOLUME_NAMES: Record<AlarmVolume, string> = {
  soft: 'Soft',
  medium: 'Medium',
  full: 'Full',
}

/** Snooze: minutes, or 0 for "until the event starts", or -1 for no snooze. */
export const SNOOZE_UNTIL_START = 0
export const SNOOZE_OFF = -1
export const SNOOZE_CHOICES = [0, 1, 2, 5, 10, 15, -1] as const

export function snoozeName(snooze: number) {
  if (snooze === SNOOZE_UNTIL_START) return 'Until it starts'
  if (snooze === SNOOZE_OFF) return 'Off'
  return `${snooze} min`
}

/** Up to this many alarms per event (cascading alarms). */
export const MAX_LEAD_TIMES = 5

export interface AlarmSettings {
  enabled?: boolean
  /** Minutes before the start; several give cascading alarms. */
  leadTimes?: number[]
  sound?: AlarmSound
  volume?: AlarmVolume
  /** Starts at `volume` and rises to full over 20 seconds. */
  escalates?: boolean
  snooze?: number
  /** Shown on the alarm in place of the event's title. */
  label?: string | null
}

export interface ResolvedAlarm {
  enabled: boolean
  /** Largest first, so in the order they ring. */
  leadTimes: number[]
  sound: AlarmSound
  volume: AlarmVolume
  escalates: boolean
  snooze: number
  label: string | null
  /** Has settings of its own (occurrence or series), not just the calendar's. */
  customized: boolean
}

/** What a calendar uses with no settings of its own. */
export function calendarDefaults(subscribed: boolean): Required<Omit<AlarmSettings, 'label'>> {
  return {
    enabled: true,
    // A subscribed calendar's events can't carry reminders of their own, so
    // ring 5 minutes before each one. Own calendars keep
    // using each event's reminders.
    leadTimes: subscribed ? [5] : [],
    sound: 'system',
    volume: 'full',
    escalates: true,
    snooze: SNOOZE_UNTIL_START,
  }
}

export function normalizeLeadTimes(leadTimes: number[]) {
  return [...new Set(leadTimes)].sort((a, b) => b - a).slice(0, MAX_LEAD_TIMES)
}

export function resolveAlarm(input: {
  calendar?: AlarmSettings | null
  series?: AlarmSettings | null
  occurrence?: AlarmSettings | null
  /** The event's own reminders (minutes before; from midnight if all-day). */
  reminders: number[]
  allDay: boolean
  subscribed: boolean
}): ResolvedAlarm {
  const base = { ...calendarDefaults(input.subscribed), ...clean(input.calendar) }
  const own = clean(input.occurrence ?? input.series)
  const label = own.label?.trim() || null
  let leadTimes = own.leadTimes
  if (!leadTimes) {
    // The event's own reminders win over the calendar's default times, and
    // all-day events only ring for reminders they ask for.
    leadTimes = input.reminders.length ? input.reminders : input.allDay ? [] : base.leadTimes
  }
  return {
    enabled: base.enabled && own.enabled !== false,
    leadTimes: normalizeLeadTimes(leadTimes),
    sound: own.sound ?? base.sound,
    volume: own.volume ?? base.volume,
    escalates: own.escalates ?? base.escalates,
    snooze: own.snooze ?? base.snooze,
    label,
    customized: Object.keys(own).length > 0,
  }
}

/** Drops unset fields, so `{ sound: undefined }` doesn't hide a fallback. */
function clean(settings?: AlarmSettings | null): AlarmSettings {
  const out: AlarmSettings = {}
  if (!settings) return out
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined && value !== null) Object.assign(out, { [key]: value })
  }
  return out
}

/** "15 and 5 min before", "10 min before and at the start", "at the start" or "none". */
export function leadTimesSummary(leadTimes: number[]) {
  const times = normalizeLeadTimes(leadTimes)
  if (!times.length) return 'none'
  const before = times.filter((m) => m > 0)
  const list = (items: string[]) =>
    items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]
  const parts = []
  if (before.length) parts.push(`${list(before.map(String))} min before`)
  if (times.some((m) => m <= 0)) parts.push('at the start')
  return parts.join(' and ')
}

/** Bundled tone file for a sound at a volume (none for the system sound). */
export function soundFile(sound: AlarmSound, volume: AlarmVolume, escalating: boolean) {
  if (sound === 'system') return null
  const suffix = volume === 'full' ? '' : `-${volume}`
  return escalating ? `${sound}${suffix}-escalating.caf` : `${sound}${suffix}.wav`
}
