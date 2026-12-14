import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import limiter from '@adonisjs/limiter/services/main'
import { errors as limiterErrors, type Limiter } from '@adonisjs/limiter'
import type { Session } from '@adonisjs/session'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { sqlTime } from '#services/database'
import { birdVerify } from '#services/bird_verify'
import SmsService, { type SmsPurpose } from '#services/sms_service'

const CODE_MINUTES = 10
const MAX_ATTEMPTS = 5

/**
 * Texts to one number asked for by people who haven't shown it's theirs, all
 * together. Bird sends a number 5 an hour, so this leaves one for its owner.
 * A day's worth is more than one connection can ask for (10 on /login and 3
 * in Settings, over each of IPv4 and IPv6), so it takes several to run out.
 */
const STRANGERS_HOURLY = 4
const STRANGERS_DAILY = 30

/** Uses one of `key`'s requests. False if there are none left. */
async function allowed(limit: Limiter, key: string) {
  try {
    await limit.consume(key)
    return true
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return false
    throw error
  }
}

/**
 * A code texted to `phone`, waiting in the session (only its hash, or null if
 * Bird has it). With Bird, `owner` names this request in `sms_code_owners`.
 */
type Slot<Data> = {
  phone: string
  trusted: boolean
  codeHash: string | null
  owner?: string
  expiresAt: string
  attempts: number
  data: Data
}

export type SendCodeOutcome = 'sent' | 'too_many' | 'unavailable'
export type CheckOutcome<Data> =
  | { ok: true; phone: string; data: Data }
  | { ok: false; reason: 'wrong' | 'expired' | 'unavailable' }

/**
 * 6-digit codes sent by text, for proving a phone number is yours (adding
 * it, or setting it up for two-factor authentication) and for signing in.
 * Each use has its own session slot, and only the session that asked can
 * use a code. A code lasts 10 minutes or 5 wrong tries.
 *
 * With Bird, there's one code per number at a time, and its tries are
 * counted there too, across sessions. The code works only for the request
 * it was last sent for (`sms_code_owners`), so a code texted for one session
 * or purpose can't be used in another that has the same number pending.
 */
export default class SmsCodeService {
  private static hash(code: string) {
    return createHmac('sha256', env.get('APP_KEY').release())
      .update(`chatter/sms-code\n${code}`)
      .digest('hex')
  }

  /**
   * Texts a new code to `phone` and keeps it in `slot` (replacing any
   * earlier one).
   *
   * `trusted`: whoever asks has shown the number is theirs (a known device,
   * or past the first sign-in step). Everyone else shares STRANGERS_HOURLY
   * and STRANGERS_DAILY. `limit` is the caller's own, on top.
   */
  static async send<Data>(
    session: Session,
    options: {
      slot: string
      phone: string
      purpose: SmsPurpose
      trusted: boolean
      limit?: { key: string; requests: number; duration: string }
      data: Data
    }
  ): Promise<SendCodeOutcome> {
    const { phone, trusted, limit } = options
    const own = limit && limiter.use({ requests: limit.requests, duration: limit.duration })
    if (own && !(await allowed(own, limit.key))) return 'too_many'
    if (!trusted && !(await this.takeStrangersText(phone))) {
      // Nothing was sent, so it doesn't count against whoever asked.
      if (own) await own.decrement(limit.key)
      return 'too_many'
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    // Checked before the hold is set below: a stranger's request doesn't take
    // the code from the owner's own, so the owner's text never signs them in.
    const owner = SmsService.usesBird ? await this.claim(phone, trusted) : undefined
    if (!(await SmsService.sendCode(phone, code, options.purpose))) return 'unavailable'
    if (trusted) await this.hold().set(this.holdKey(phone), 1)
    session.put(options.slot, {
      phone,
      trusted,
      codeHash: SmsService.usesBird ? null : this.hash(code),
      owner,
      expiresAt: DateTime.now().plus({ minutes: CODE_MINUTES }).toISO()!,
      attempts: 0,
      data: options.data,
    } satisfies Slot<Data>)
    return 'sent'
  }

  /* --------------------------------- Owner --------------------------------- */

  private static phoneKey(phone: string) {
    return createHmac('sha256', env.get('APP_KEY').release())
      .update(`chatter/sms-owner\n${phone}`)
      .digest('hex')
  }

  /**
   * Makes this request the one Bird's code for `phone` is for, and returns
   * its id. A stranger's request leaves a trusted one's in place (and gets an
   * id that matches nothing).
   */
  private static async claim(phone: string, trusted: boolean) {
    const owner = randomBytes(32).toString('base64url')
    if (!trusted && (await this.hold().isBlocked(this.holdKey(phone)))) return owner
    const now = DateTime.utc()
    // Nothing kept longer than a code lasts.
    await db.from('sms_code_owners').where('expires_at', '<', sqlTime(now)).delete()
    const expiresAt = sqlTime(now.plus({ minutes: CODE_MINUTES }))
    await db
      .table('sms_code_owners')
      .insert({ phone_key: this.phoneKey(phone), owner, expires_at: expiresAt })
      .onConflict('phone_key')
      .merge(['owner', 'expires_at'])
    return owner
  }

  /** Whether Bird's current code for `pending.phone` was sent for this request. */
  private static async owns(pending: Slot<unknown>) {
    if (!pending.owner) return false
    const row = await db
      .from('sms_code_owners')
      .where('phone_key', this.phoneKey(pending.phone))
      .where('expires_at', '>', sqlTime(DateTime.utc()))
      .first()
    if (!row) return false
    const given = Buffer.from(pending.owner)
    const kept = Buffer.from(String(row.owner))
    return given.length === kept.length && timingSafeEqual(given, kept)
  }

  /** Bird's code is used up: nobody else can claim a right answer to it. */
  private static async release(pending: Slot<unknown>) {
    await db
      .from('sms_code_owners')
      .where('phone_key', this.phoneKey(pending.phone))
      .where('owner', pending.owner ?? '')
      .delete()
  }

  /* ------------------------------- Strangers ------------------------------- */

  /** One of the hour's texts. Each has its own hour, so the limit holds in any 60 minutes. */
  private static hourly() {
    return limiter.use({ requests: 1, duration: '1 hour' })
  }

  private static hourlyKeys(phone: string) {
    return Array.from({ length: STRANGERS_HOURLY }, (_, i) => `sms_strangers_hour:${i}:${phone}`)
  }

  private static daily() {
    return limiter.use({ requests: STRANGERS_DAILY, duration: '24 hours' })
  }

  private static dailyKey(phone: string) {
    return `sms_strangers_day:${phone}`
  }

  /** Counts a text asked for by a stranger. False if `phone` can't get more for now. */
  private static async takeStrangersText(phone: string) {
    for (const key of this.hourlyKeys(phone)) {
      if (!(await allowed(this.hourly(), key))) continue
      if (await allowed(this.daily(), this.dailyKey(phone))) return true
      await this.hourly().delete(key)
      return false
    }
    return false
  }

  /** Seconds until a stranger can have `phone` texted (0 when they can now). */
  static async strangersWait(phone: string) {
    const hour = await Promise.all(
      this.hourlyKeys(phone).map((key) => this.hourly().availableIn(key))
    )
    return Math.max(Math.min(...hour), await this.daily().availableIn(this.dailyKey(phone)))
  }

  /**
   * Runs while a trusted code is out. Bird ends a code after a few wrong
   * tries, whoever makes them, so strangers' tries don't reach it meanwhile.
   */
  private static hold() {
    return limiter.use({ requests: 1, duration: `${CODE_MINUTES} minutes` })
  }

  private static holdKey(phone: string) {
    return `sms_hold:${phone}`
  }

  /* -------------------------------- Checking ------------------------------- */

  /** What's waiting in `slot`, if anything (and not expired). */
  static pending<Data>(session: Session, slot: string) {
    const pending: Slot<Data> | undefined = session.get(slot)
    if (!pending || DateTime.fromISO(pending.expiresAt) < DateTime.now()) return null
    return { phone: pending.phone, data: pending.data }
  }

  static forget(session: Session, slot: string) {
    session.forget(slot)
  }

  private static async matches(pending: Slot<unknown>, code: string) {
    // Anything else typed into the same box (a recovery code) stays here.
    if (!/^\d{6}$/.test(code)) return 'wrong'
    // Looks like any wrong code, so it doesn't reveal that the owner is signing in.
    if (!pending.trusted && (await this.hold().isBlocked(this.holdKey(pending.phone)))) {
      return 'wrong'
    }
    if (pending.codeHash === null) {
      // A newer code went out for another request; Bird's is that one's now.
      // Not checked with Bird, so it isn't one of that code's tries either.
      if (!(await this.owns(pending))) return 'expired'
      return birdVerify.check(pending.phone, code)
    }
    const given = Buffer.from(this.hash(code))
    return timingSafeEqual(given, Buffer.from(pending.codeHash)) ? 'right' : 'wrong'
  }

  /** Checks `code` against `slot`. A right code is used up. */
  static async check<Data>(
    session: Session,
    slot: string,
    code: string
  ): Promise<CheckOutcome<Data>> {
    const pending: Slot<Data> | undefined = session.get(slot)
    if (!pending || DateTime.fromISO(pending.expiresAt) < DateTime.now()) {
      session.forget(slot)
      return { ok: false, reason: 'expired' }
    }

    let outcome: 'right' | 'wrong' | 'expired'
    try {
      outcome = await this.matches(pending, code.replace(/\s/g, ''))
    } catch (error) {
      logger.error({ err: error }, "Couldn't check a texted code")
      return { ok: false, reason: 'unavailable' }
    }
    if (outcome !== 'right') {
      pending.attempts += 1
      if (outcome === 'expired' || pending.attempts >= MAX_ATTEMPTS) {
        session.forget(slot)
        return { ok: false, reason: 'expired' }
      }
      session.put(slot, pending)
      return { ok: false, reason: 'wrong' }
    }

    session.forget(slot)
    if (pending.codeHash === null) await this.release(pending)
    if (pending.trusted) await this.hold().delete(this.holdKey(pending.phone))
    return { ok: true, phone: pending.phone, data: pending.data }
  }
}
