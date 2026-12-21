/**
 * Reminders about unread messages ("follow-ups"), on the iPhone only.
 *
 * The server never learns what was read, so it can't send these. The
 * phone's notification extension (NotificationService.swift) schedules
 * them as local notifications when a new-message notification arrives,
 * and the app takes them back once the message is read, deleted or gone.
 *
 *   10 minutes   one for every message.
 *   the rest     one series per chat, counted from the oldest message
 *                there that hasn't been read. A newer message doesn't
 *                start another series while an older one is still unread.
 *
 * Each one can be turned on or off on this phone (Settings → Messages).
 * The times themselves live in FollowUps.swift; keep the ids in step.
 */
export const FOLLOW_UPS = [
  { id: '10m', label: '10 minutes', each: true },
  { id: '1h', label: '1 hour', each: false },
  { id: '24h', label: '24 hours', each: false },
  { id: '3d', label: '3 days', each: false },
  { id: '7d', label: '7 days', each: false },
  { id: '1mo', label: '1 month', each: false },
] as const

export type FollowUpId = (typeof FOLLOW_UPS)[number]['id']
export type FollowUpSettings = Record<FollowUpId, boolean>

/** On until turned off: the first three. The later ones are for people who ask. */
export const DEFAULT_FOLLOW_UPS: FollowUpSettings = {
  '10m': true,
  '1h': true,
  '24h': true,
  '3d': false,
  '7d': false,
  '1mo': false,
}

/** What was saved, with anything missing or not a boolean as the default. */
export function followUpSettings(saved: unknown): FollowUpSettings {
  const settings = { ...DEFAULT_FOLLOW_UPS }
  if (saved && typeof saved === 'object') {
    for (const { id } of FOLLOW_UPS) {
      const value = (saved as Record<string, unknown>)[id]
      if (typeof value === 'boolean') settings[id] = value
    }
  }
  return settings
}

/** The ids that are on, in order: what the phone is told (FollowUps.configure). */
export const enabledFollowUps = (settings: FollowUpSettings): FollowUpId[] =>
  FOLLOW_UPS.filter(({ id }) => settings[id]).map(({ id }) => id)
