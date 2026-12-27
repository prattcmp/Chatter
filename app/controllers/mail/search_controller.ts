import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import Message from '#models/mail/message'
import { listItem, sealedSummary } from '#services/mail/message_presenter'
import { withLabelIds } from '#services/mail/labels'
import { SEARCH_TEXT_LIMIT } from '#shared/mail/search_terms'

/** Messages per page of the feed. */
const PAGE = 200

/**
 * Each sync starts again this far before the last change it saw: saves
 * are stamped to the second, so a message saved in that same second after
 * the feed was read would otherwise be missed. Sending a few again is
 * harmless.
 */
const OVERLAP_SECONDS = 2

const feedValidator = vine.create({
  cursor: vine.string().maxLength(200).optional(),
})

type Cursor = { t: string; id: number }

function readCursor(value: string | undefined): Cursor | null {
  if (!value) return null
  try {
    const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (typeof cursor?.t !== 'string' || !Number.isInteger(cursor?.id)) return null
    return DateTime.fromISO(cursor.t).isValid ? cursor : null
  } catch {
    return null
  }
}

const writeCursor = (cursor: Cursor) =>
  Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')

/**
 * The feed the desktop and phone apps build their on-device search from
 * (frontend/lib/search_index.ts): every message's list details with the
 * words it's found by (its addresses, subject and the start of its text),
 * oldest change first, a page at a time. Each page ends with a cursor to
 * ask for the next; the last page's cursor is where the next sync starts,
 * so only what changed since is sent.
 *
 * Messages deleted for good leave no trace to send, so every page also
 * says how many messages there are and what their ids add up to. When
 * that doesn't match the device's copy, it asks for the full list of ids
 * (`ids`) and drops the rest.
 */
export default class SearchController {
  async changes({ auth, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const { cursor: raw } = await request.validateUsing(feedValidator, { data: request.qs() })
    const cursor = readCursor(raw)

    const changedAt = db.raw('coalesce(updated_at, created_at)')
    const query = Message.query()
      .where('userId', user.id)
      .withCount('attachments')
      .orderByRaw('coalesce(updated_at, created_at) asc')
      .orderBy('id', 'asc')
      .limit(PAGE + 1)
    if (cursor) {
      const format = query.client.dialect.dateTimeFormat
      const at = DateTime.fromISO(cursor.t).setZone('local').toFormat(format)
      query.where((after) => {
        after
          .where(changedAt, '>', at)
          .orWhere((same) => same.where(changedAt, at).where('id', '>', cursor.id))
      })
    }
    const rows = await query
    const more = rows.length > PAGE
    const page = await withLabelIds(rows.slice(0, PAGE))

    const last = page.at(-1)
    let next: Cursor | null = cursor
    if (last) {
      const at = (last.updatedAt ?? last.createdAt).toUTC()
      next = more
        ? { t: at.toISO()!, id: last.id }
        : { t: at.minus({ seconds: OVERLAP_SECONDS }).toISO()!, id: 0 }
    }

    const [totals] = await db
      .from('mail_messages')
      .where('user_id', user.id)
      .count('* as count')
      .sum('id as idSum')

    return {
      messages: page.map((message) => ({
        ...listItem(message),
        cc: message.sealKey ? [] : message.cc,
        bcc: message.sealKey ? [] : message.bcc,
        text: message.textBody.slice(0, SEARCH_TEXT_LIMIT),
        // Kept encrypted: the words come out on the device.
        ...(message.sealKey && { sealed: sealedSummary(message, { text: true }) }),
      })),
      cursor: next ? writeCursor(next) : null,
      more,
      count: Number(totals?.count ?? 0),
      idSum: Number(totals?.idSum ?? 0),
    }
  }

  /** Every message id the user has, for the device to drop what's gone. */
  async ids({ auth }: HttpContext) {
    const rows: { id: number }[] = await db
      .from('mail_messages')
      .where('user_id', auth.getUserOrFail().id)
      .select('id')
      .orderBy('id')
    return { ids: rows.map((row) => Number(row.id)) }
  }
}
