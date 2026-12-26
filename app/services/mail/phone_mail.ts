import { DateTime } from 'luxon'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import MailDeviceService from '#services/mail/mail_device_service'
import MailSyncService from '#services/mail/mail_sync_service'
import { runInBackground } from '#services/mail/background'
import { inboxOnly } from '#services/mail/mailbox_view'
import { sqlTime } from '#services/mail/scheduler'
import PushService from '#services/push_service'

/** How often accounts that are due are looked for. */
const EVERY_MS = 60_000
/** Accounts synced at the same time. */
const AT_ONCE = 4
/** An account whose server refused us is left alone this long, so a wrong password doesn't lock it. */
const RETRY_MINUTES = 60
/**
 * Apple asks for no more than two or three silent notifications an hour, and
 * holds back an app that sends more. Mail that comes sooner after the last
 * one waits its turn.
 */
export const WAKE_EVERY_MS = 20 * 60_000

/**
 * Has mail on people's iPhones before they open the app.
 *
 * Mail otherwise comes to this server only when an app asks for it, so there
 * would be nothing new for a phone to fetch. For everyone with a phone that
 * fetches mail while the app is closed (MailDeviceService), this:
 *
 * - checks their mail accounts every few minutes (EMAIL_CHECK_MINUTES),
 *   except ones an open app has just checked;
 * - wakes their phones when something new is in the Inbox, with a silent
 *   notification that says nothing about it;
 * - wakes phones that fetch a mailbox themselves every so often, with the same
 *   notification (wakeFetchers).
 *
 * When iPhones were last woken is kept in memory: after a restart, one may be
 * woken a little early.
 */
export default class PhoneMail {
  private static timer: ReturnType<typeof setInterval> | null = null
  private static running: Promise<unknown> | null = null
  private static stopping = false
  /** When each person's phones were last woken. */
  private static wokenAt = new Map<number, number>()
  /** People with new mail since then. */
  private static waiting = new Set<number>()

  static start() {
    if (this.timer || !(this.checkMinutes > 0)) return
    this.stopping = false
    this.timer = setInterval(() => void this.tick(), EVERY_MS)
    this.timer.unref?.()
  }

  static async stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.stopping = true
    await this.running
  }

  /** For tests: forget who was woken. */
  static reset() {
    this.wokenAt.clear()
    this.waiting.clear()
  }

  private static get checkMinutes() {
    return config.get<number>('email.checkMinutes')
  }

  private static async tick() {
    if (this.running) return
    this.running = this.wakeWaiting()
      .then(() => this.wakeFetchers())
      .then(() => this.checkDue())
      .catch((error) => logger.warn({ err: error }, 'Checking mail for phones failed'))
      .finally(() => (this.running = null))
  }

  /** Syncs every account that's due, for people whose phone fetches mail. */
  static async checkDue(now = DateTime.now()) {
    const query = MailAccount.query()
    const before = (minutes: number) => sqlTime(query, now.minus({ minutes }))
    const due = await query
      .whereNotNull('imapHost')
      .whereIn('userId', MailDeviceService.owners())
      .where((when) => {
        when
          .whereNull('lastSyncedAt')
          .orWhere((ok) =>
            ok.whereNull('lastSyncError').where('lastSyncedAt', '<=', before(this.checkMinutes))
          )
          .orWhere((failed) =>
            failed
              .whereNotNull('lastSyncError')
              .where('lastSyncedAt', '<=', before(Math.max(RETRY_MINUTES, this.checkMinutes)))
          )
      })
      .orderBy('lastSyncedAt', 'asc')
    const accounts = due.filter((account) => account.canFetch)
    let next = 0
    const worker = async () => {
      while (next < accounts.length && !this.stopping) await MailSyncService.sync(accounts[next++])
    }
    await Promise.all(Array.from({ length: AT_ONCE }, worker))
    return accounts.length
  }

  /**
   * The newest message in someone's unified Inbox (by when it came here), to
   * tell what's new after a sync. That Inbox is what a phone fetches, so mail
   * in a mailbox left out of it wakes nobody.
   */
  static async newestInInbox(userId: number) {
    const limit = await inboxOnly(userId, 'inUnifiedInbox')
    const newest = await limit(Message.query()).orderBy('id', 'desc').select('id').first()
    return newest?.id ?? 0
  }

  /**
   * After a sync brought something in: once the rules have run (background
   * jobs run in order), wakes the phones if any of it is still in the Inbox.
   */
  static queueArrived(userId: number, newestBefore: number) {
    runInBackground(`new mail for user ${userId}`, async () => {
      if ((await this.newestInInbox(userId)) > newestBefore) await this.arrived(userId)
    })
  }

  /** Something new is in the Inbox: wakes the phones, now or when their turn comes. */
  static async arrived(userId: number, now = Date.now()) {
    if (now - (this.wokenAt.get(userId) ?? 0) < WAKE_EVERY_MS) {
      this.waiting.add(userId)
      return
    }
    this.waiting.delete(userId)
    const [device] = await MailDeviceService.owners().where('userId', userId).limit(1)
    if (!device) return
    this.wokenAt.set(userId, now)
    await PushService.wakeForMail(userId)
  }

  /**
   * Wakes phones to look for new mail themselves, in mailboxes that only their
   * owner's devices fetch and that none of them has fetched for a while. This
   * server can't tell whether there is any.
   */
  static async wakeFetchers(now = Date.now()) {
    const query = MailAccount.query()
    const before = sqlTime(query, DateTime.fromMillis(now - WAKE_EVERY_MS))
    const due = await query
      .where('fetchedBy', 'devices')
      .whereIn('userId', MailDeviceService.owners())
      .where((when) => when.whereNull('lastSyncedAt').orWhere('lastSyncedAt', '<=', before))
      .distinct('userId')
    for (const { userId } of due) {
      if (now - (this.wokenAt.get(userId) ?? 0) >= WAKE_EVERY_MS) await this.arrived(userId, now)
    }
  }

  /** Wakes the phones whose turn has come. */
  static async wakeWaiting(now = Date.now()) {
    for (const userId of [...this.waiting]) await this.arrived(userId, now)
    // Only people woken recently matter.
    for (const [userId, at] of this.wokenAt) {
      if (now - at >= WAKE_EVERY_MS) this.wokenAt.delete(userId)
    }
  }
}
