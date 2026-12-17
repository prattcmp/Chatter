import { EventEmitter } from 'node:events'
import db from '@adonisjs/lucid/services/db'
import limiter from '@adonisjs/limiter/services/main'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { transact } from '#services/database'
import {
  AnonymousError,
  hashToken,
  inDays,
  inMonths,
  notFound,
  tokenMatches,
} from '#services/anonymous'
import PassService, { type Pass } from '#services/pass_service'
import PushService from '#services/push_service'
import { pushTokenKey, sealPushToken } from '#services/push_link'

/** Unread messages are dropped after this; senders re-send when asked. */
const MESSAGE_DAYS = 30
const IDLE_MONTHS = 6
export const MAX_WAITING = 1000
const MAX_BOARD_ENTRIES = 300
/**
 * Entries a board takes for free. Past this, each one costs a pass, so
 * filling a board (anyone with its token can post, a removed member too)
 * takes passes from an account's daily allowance.
 */
export const FREE_BOARD_ENTRIES = 100

/** Below this, its owner is told to add more. */
const PREKEYS_LOW = 3
const MAX_PREKEYS = 40
/**
 * One-time keys a mailbox hands out in an hour, whoever asks. Anyone with
 * the send token (every member, and a removed one) can ask, so without this
 * they could take them all and leave new sessions on the signed prekey
 * alone. Past it, `bundle` gives none, as when they've run out.
 */
export const ONE_TIME_PER_HOUR = 10

export type OneTimeKeys = { batch: string; keys: string[] }
export type ReadBox = { id: string; read: string }
export type SendBox = { id: string; send: string }

/**
 * Mailboxes and chat boards. All the server knows is that whoever holds a
 * mailbox's send token may put messages in, and whoever holds its read
 * token may take them out. Neither token says who that is.
 */
export default class MailboxService {
  /** "Something arrived", for open streams. In memory only. */
  static readonly arrivals = new EventEmitter().setMaxListeners(0)

  /* ------------------------------- Mailboxes ------------------------------- */

  /** Safe to retry: the same mailbox again costs nothing and changes nothing. */
  static async create(
    input: ReadBox & SendBox & { pass: Pass; bundle: string; oneTime: OneTimeKeys }
  ) {
    await transact(async (trx) => {
      const existing = await trx.from('mailboxes').where('id', input.id).first()
      if (existing) {
        if (tokenMatches(input.read, existing.read_hash)) return
        throw new AnonymousError(409, 'taken')
      }
      await PassService.spend(input.pass, trx)
      await trx.table('mailboxes').insert({
        id: input.id,
        read_hash: hashToken(input.read),
        send_hash: hashToken(input.send),
        bundle: input.bundle,
        expires_on: inMonths(IDLE_MONTHS),
      })
      await this.insertKeys(trx, input.id, input.oneTime)
    })
  }

  private static async insertKeys(
    client: { table: typeof db.table },
    id: string,
    { batch, keys }: OneTimeKeys
  ) {
    for (const body of keys) {
      await client.table('mailbox_prekeys').insert({ mailbox_id: id, batch, body })
    }
  }

  private static async keyCount(id: string) {
    const [{ total }] = await db.from('mailbox_prekeys').where('mailbox_id', id).count('* as total')
    return Number(total)
  }

  /**
   * More one-time keys, and/or a new bundle: browsers replace their signed
   * prekeys every month. Only the owner (read token) can do either. The
   * bundle is checked by senders against the identity they pinned, so a
   * wrong one only stops new sessions to this mailbox.
   */
  static async addKeys(input: ReadBox & { oneTime?: OneTimeKeys; bundle?: string }) {
    const [box] = await this.readable([input])
    if (!box) throw notFound()
    if (!input.oneTime && !input.bundle) throw new AnonymousError(422, 'invalid')
    const oneTime = input.oneTime
    if (oneTime) {
      const count = await this.keyCount(box.id)
      if (count + oneTime.keys.length > MAX_PREKEYS) throw new AnonymousError(409, 'full')
    }
    await transact(async (trx) => {
      if (input.bundle) {
        await trx.from('mailboxes').where('id', box.id).update({ bundle: input.bundle })
      }
      if (oneTime) await this.insertKeys(trx, box.id, oneTime)
    })
  }

  private static async forSending({ id, send }: SendBox) {
    const box = await db.from('mailboxes').where('id', id).first()
    if (!box) return null
    const old = box.old_send_hash && tokenMatches(send, box.old_send_hash)
    return tokenMatches(send, box.send_hash) || old ? box : null
  }

  /**
   * A new send token, for when someone who knew the old one left a group
   * (the group moved to a new board). Only the owner (read token) can do it.
   * `keepOld` keeps the old one working too, until the others have the new
   * one; asking again without it retires the old one. Safe to retry.
   */
  static async rekey(input: ReadBox & { send: string; keepOld: boolean }) {
    const [box] = await this.readable([input])
    if (!box) throw notFound()
    if (tokenMatches(input.send, box.send_hash)) {
      if (!input.keepOld && box.old_send_hash) {
        await db.from('mailboxes').where('id', box.id).update({ old_send_hash: null })
      }
      return
    }
    await db
      .from('mailboxes')
      .where('id', box.id)
      .update({
        send_hash: hashToken(input.send),
        old_send_hash: input.keepOld ? box.send_hash : null,
      })
  }

  /** The boxes whose read token is right. Others are left out, not refused. */
  static async readable(boxes: ReadBox[]) {
    const rows = await db.from('mailboxes').whereIn(
      'id',
      boxes.map((b) => b.id)
    )
    const tokens = new Map(boxes.map((b) => [b.id, b.read]))
    return rows.filter((row) => tokenMatches(tokens.get(row.id)!, row.read_hash))
  }

  private static async readableIds(boxes: ReadBox[]) {
    const rows = await this.readable(boxes)
    return rows.map((row) => row.id as string)
  }

  /** Keys for starting a session, with a one-time key nobody else gets. */
  static async bundle(box: SendBox) {
    const found = await this.forSending(box)
    if (!found) throw notFound()
    if (!(await this.mayTakeKey(found.id))) return { bundle: found.bundle as string, oneTime: null }
    const oneTime = await transact(async (trx) => {
      const row = await trx
        .from('mailbox_prekeys')
        .where('mailbox_id', found.id)
        .orderBy('id')
        .first()
      if (row) await trx.from('mailbox_prekeys').where('id', row.id).delete()
      return row ? { batch: row.batch as string, key: row.body as string } : null
    })
    return { bundle: found.bundle as string, oneTime }
  }

  private static async mayTakeKey(id: string) {
    try {
      await limiter
        .use({ requests: ONE_TIME_PER_HOUR, duration: '1 hour' })
        .consume(`prekeys:${id}`)
      return true
    } catch (error) {
      if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return false
      throw error
    }
  }

  /**
   * Delivers to each mailbox, and says which are gone (so the sender can
   * forget that browser) or full (try later).
   *
   * Every message has a `ring`, but only on new texts to other people is it
   * one that notifies their phone. On the rest (copies for the sender's own
   * browsers, name changes) it's random. Without the mailbox's ring key,
   * which we only have while notifications are on, both look the same.
   *
   * `peek` is the same: a sealed preview for the phone, or random bytes.
   * It's never stored, only passed on with the notification.
   */
  static async send(
    messages: (SendBox & { ref: string; body: string; ring?: string; peek?: string })[]
  ) {
    const gone: string[] = []
    const full: string[] = []
    for (const message of messages) {
      const box = await this.forSending(message)
      if (!box) {
        gone.push(message.id)
        continue
      }
      const [{ total }] = await db
        .from('mailbox_messages')
        .where('mailbox_id', box.id)
        .count('* as total')
      if (Number(total) >= MAX_WAITING) {
        full.push(box.id)
        continue
      }
      const retry = await db
        .from('mailbox_messages')
        .where({ mailbox_id: box.id, ref: message.ref })
        .first()
      await db
        .table('mailbox_messages')
        .insert({
          mailbox_id: box.id,
          ref: message.ref,
          body: message.body,
          expires_on: inDays(MESSAGE_DAYS),
        })
        .onConflict(['mailbox_id', 'ref'])
        .ignore()
      this.arrivals.emit(box.id)
      if (message.ring && !retry) {
        PushService.notifyMailbox(box.id, message.ref, message.ring, message.peek)
      }
    }
    return { gone, full }
  }

  /** Waiting messages, oldest first, and which of the mailboxes still exist. */
  static async read(boxes: ReadBox[], limit = 100) {
    const open = await this.readable(boxes)
    const ids = open.map((box) => box.id as string)
    const expiration = inMonths(IDLE_MONTHS)
    const renew = open.filter((box) => box.expires_on < expiration).map((box) => box.id)
    if (renew.length) {
      await db.from('mailboxes').whereIn('id', renew).update({ expires_on: expiration })
    }
    const rows = await db
      .from('mailbox_messages')
      .whereIn('mailbox_id', ids)
      .orderBy('id')
      .limit(limit)
    const stocked = await db
      .from('mailbox_prekeys')
      .whereIn('mailbox_id', ids)
      .groupBy('mailbox_id')
      .havingRaw('count(*) >= ?', [PREKEYS_LOW])
      .select('mailbox_id')
    const enough = new Set(stocked.map((r) => r.mailbox_id))
    return {
      open: ids,
      /** Mailboxes that need more one-time keys. */
      low: ids.filter((id) => !enough.has(id)),
      messages: rows.map((r) => ({ id: r.id, box: r.mailbox_id, ref: r.ref, body: r.body })),
    }
  }

  static async ack(boxes: ReadBox[], messageIds: number[]) {
    const ids = await this.readableIds(boxes)
    await db.from('mailbox_messages').whereIn('mailbox_id', ids).whereIn('id', messageIds).delete()
  }

  static async remove(boxes: ReadBox[]) {
    const ids = await this.readableIds(boxes)
    await db.from('mailboxes').whereIn('id', ids).delete()
  }

  /**
   * Notifies the phone with this APNs token about new texts in these
   * mailboxes, or (`token` null) stops. Only ever done when the mailbox's
   * owner asks. Kept by the phone's token, not its account's registration,
   * and only in a form that needs APP_KEY to match (M-B, see push_link.ts).
   */
  static async setNotifications(boxes: (ReadBox & { ringKey: string })[], token: string | null) {
    const ids = await this.readableIds(boxes)
    const registration =
      token && (await db.from('push_registrations').where('apns_token', token).first())
    if (token && !registration) throw new AnonymousError(409, 'unregistered')
    await transact(async (trx) => {
      await trx.from('mailbox_pushes').whereIn('mailbox_id', ids).delete()
      if (!token) return
      const tokenKey = pushTokenKey(token)
      for (const { id, ringKey } of boxes.filter((box) => ids.includes(box.id))) {
        await trx.table('mailbox_pushes').insert({
          mailbox_id: id,
          token_key: tokenKey,
          token_sealed: sealPushToken(token),
          ring_key: ringKey,
        })
      }
    })
  }

  /* --------------------------------- Boards -------------------------------- */

  static async createBoard(input: { pass: Pass; id: string; token: string }) {
    await transact(async (trx) => {
      const existing = await trx.from('chat_boards').where('id', input.id).first()
      if (existing) {
        if (tokenMatches(input.token, existing.token_hash)) return
        throw new AnonymousError(409, 'taken')
      }
      await PassService.spend(input.pass, trx)
      await trx.table('chat_boards').insert({
        id: input.id,
        token_hash: hashToken(input.token),
        expires_on: inMonths(IDLE_MONTHS),
      })
    })
  }

  private static async board(id: string, token: string) {
    const board = await db.from('chat_boards').where('id', id).first()
    if (!board || !tokenMatches(token, board.token_hash)) throw notFound()
    const expiration = inMonths(IDLE_MONTHS)
    if (board.expires_on < expiration) {
      await db.from('chat_boards').where('id', id).update({ expires_on: expiration })
    }
    return board
  }

  /**
   * Entries can only be added, so nobody can erase another member's. Past
   * FREE_BOARD_ENTRIES, a post needs a pass (402 `pass_needed` without one).
   * Counted and added in one transaction, so posts sent together can't
   * squeeze past the limits.
   */
  static async post(input: { id: string; token: string; ref: string; body: string; pass?: Pass }) {
    await this.board(input.id, input.token)
    await transact(async (trx) => {
      const same = await trx
        .from('chat_board_entries')
        .where('board_id', input.id)
        .where('ref', input.ref)
        .first()
      // A retry of one that went in: nothing to do, and nothing to pay.
      if (same) return
      const [{ total }] = await trx
        .from('chat_board_entries')
        .where('board_id', input.id)
        .count('* as total')
      if (Number(total) >= MAX_BOARD_ENTRIES) throw new AnonymousError(409, 'full')
      if (Number(total) >= FREE_BOARD_ENTRIES) {
        if (!input.pass) throw new AnonymousError(402, 'pass_needed')
        await PassService.spend(input.pass, trx)
      }
      await trx
        .table('chat_board_entries')
        .insert({ board_id: input.id, ref: input.ref, body: input.body })
    })
  }

  static async entries(input: { id: string; token: string; after: number }) {
    await this.board(input.id, input.token)
    const rows = await db
      .from('chat_board_entries')
      .where('board_id', input.id)
      .where('id', '>', input.after)
      .orderBy('id')
    return { entries: rows.map((r) => ({ id: r.id as number, body: r.body as string })) }
  }
}
