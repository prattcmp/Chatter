import { createHash, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'

/** A refusal the browser can act on. Never says more than it has to. */
export class AnonymousError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code)
  }
}

/** A wrong token and a missing row look the same. */
export const notFound = () => new AnonymousError(404, 'not_found')

export function hashToken(token: string) {
  return createHash('sha256').update(token).digest('base64url')
}

export function tokenMatches(token: string, hash: string) {
  const a = Buffer.from(hashToken(token))
  const b = Buffer.from(hash)
  return a.length === b.length && timingSafeEqual(a, b)
}

export const today = () => DateTime.utc().toISODate()

export const inDays = (days: number) => DateTime.utc().plus({ days }).toISODate()

/**
 * An expiration date about `months` away, rounded to the end of a month: renewing it
 * changes the row at most monthly, so it doesn't record when it was used.
 */
export const inMonths = (months: number) =>
  DateTime.utc().plus({ months }).endOf('month').toISODate()!

const EXPIRING = [
  'blob_parts',
  'blobs',
  'mailbox_messages',
  'mailboxes',
  'chat_boards',
  'vaults',
  'spent_passes',
  'pass_keys',
  'chat_invitations',
]

/** Deletes everything past its date. */
export async function pruneExpired() {
  for (const table of EXPIRING) await db.from(table).where('expires_on', '<', today()!).delete()
}
