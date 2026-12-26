import { createHash, randomBytes } from 'node:crypto'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import MailDevice from '#models/mail/mail_device'
import { sqlTime } from '#services/mail/scheduler'

/** How long the website may, before it asks again: its sign-in at the provider lasts an hour. */
const WEBSITE_HOURS = 2

/** Encrypted cookie naming this phone's row, so signing out can drop it. */
const CURRENT_COOKIE = 'mail_device'

/**
 * How long a phone may go on fetching without the app being opened: as
 * long as "Keep me signed in" lasts.
 */
const LIFETIME_DAYS = 90

const hashOf = (key: string) => createHash('sha256').update(key).digest('hex')

/**
 * The key an iPhone fetches mail with while the app is closed.
 *
 * It isn't the app's session, on purpose. A session (and its "stay signed
 * in" token) changes as it's used, so a fetch in the background could sign
 * the app out by using an old one, and would keep it signed in for good
 * without anyone opening it. This key only reads what the phone keeps ready
 * (GET /api/mail/ready), and brings in mail for mailboxes the phone fetches
 * itself (CourierService). It can't open other mail, send anything through
 * this server, or sign in. It goes when this phone signs out, when other sessions are
 * signed out, and 90 days after the app was last opened.
 */
export default class MailDeviceService {
  /**
   * Called when the app opens. With `renew`, the phone says it still has its
   * key: if that's this account's, it just lasts longer, and null comes back.
   * Otherwise returns a new key, which is never shown again.
   */
  static async keep(ctx: HttpContext, user: User, renew: boolean) {
    const id = this.currentId(ctx)
    const current = id ? await MailDevice.find(id) : null
    const expiresAt = DateTime.now().plus({ days: LIFETIME_DAYS })
    if (current && renew && current.userId === user.id && current.expiresAt > DateTime.now()) {
      await current.merge({ expiresAt }).save()
      return null
    }
    // Someone else's before, expired, or the phone lost its key.
    await current?.delete()
    const key = randomBytes(32).toString('base64url')
    const device = await MailDevice.create({ userId: user.id, keyHash: hashOf(key), expiresAt })
    ctx.response.encryptedCookie(CURRENT_COOKIE, device.id, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: '400 days',
    })
    return key
  }

  /**
   * A key for the website, while it's open: to bring in mail for a mailbox
   * the person just signed in to there, and to send. Each tab has its own.
   */
  static async forWebsite(user: User) {
    const key = randomBytes(32).toString('base64url')
    await MailDevice.create({
      userId: user.id,
      keyHash: hashOf(key),
      website: true,
      expiresAt: DateTime.now().plus({ hours: WEBSITE_HOURS }),
    })
    return key
  }

  /** The device whose key came with a request (Authorization: Bearer …). */
  static async fromRequest(request: HttpContext['request']) {
    const [, key] = /^Bearer ([\w-]{43})$/.exec(request.header('authorization') ?? '') ?? []
    return key ? this.find(key) : null
  }

  /** The phone this key belongs to, if it's still good. */
  static async find(key: string) {
    const device = await MailDevice.findBy('keyHash', hashOf(key))
    return device && device.expiresAt > DateTime.now() ? device : null
  }

  /** This phone stops fetching (signing out). */
  static async forgetCurrent(ctx: HttpContext) {
    const id = this.currentId(ctx)
    if (!id) return
    await MailDevice.query().where('id', id).delete()
    ctx.response.clearCookie(CURRENT_COOKIE)
  }

  /** Every other phone of `user` stops fetching (their sessions were signed out). */
  static async revokeOthers(ctx: HttpContext, user: User) {
    await MailDevice.query()
      .where('userId', user.id)
      .whereNot('id', this.currentId(ctx) ?? 0)
      .delete()
  }

  /** The people with a phone that fetches, for a query on `user_id`. */
  static owners() {
    const query = MailDevice.query()
    return query
      .where('website', false)
      .where('expiresAt', '>', sqlTime(query, DateTime.now()))
      .select('userId')
  }

  static async pruneExpired() {
    const query = MailDevice.query()
    const removed = await query.where('expiresAt', '<=', sqlTime(query, DateTime.now())).delete()
    return Number(Array.isArray(removed) ? removed[0] : removed)
  }

  private static currentId(ctx: HttpContext) {
    return Number(ctx.request.encryptedCookie(CURRENT_COOKIE)) || null
  }
}
