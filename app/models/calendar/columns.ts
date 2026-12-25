import { DateTime } from 'luxon'

const FORMAT = 'yyyy-MM-dd HH:mm:ss'

/**
 * Times in the calendar's tables are always UTC, whatever time zone the
 * server runs in: events are moments, and syncing compares them as text.
 */
export const utc = {
  prepare: (value: DateTime | null | undefined) => value?.toUTC().toFormat(FORMAT) ?? null,
  consume: (value: unknown) => {
    if (value === null || value === undefined) return null
    if (value instanceof DateTime) return value.toUTC()
    // MySQL's driver reads what's stored as a local time.
    if (value instanceof Date) {
      return DateTime.fromJSDate(value).setZone('utc', { keepLocalTime: true })
    }
    return DateTime.fromSQL(String(value), { zone: 'utc' })
  },
}

/** Lucid stores times to the second; a query compares the same way. */
export function sqlTime(value: DateTime | number) {
  const at = typeof value === 'number' ? DateTime.fromMillis(value) : value
  return at.toUTC().toFormat(FORMAT)
}
