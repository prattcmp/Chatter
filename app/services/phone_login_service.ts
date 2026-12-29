import limiter from '@adonisjs/limiter/services/main'
import { errors as limiterErrors } from '@adonisjs/limiter'
import type { HttpContext } from '@adonisjs/core/http'
import type { Session } from '@adonisjs/session'
import User from '#models/user'
import KnownPhone from '#services/known_phone'
import { networkOf } from '#services/network'
import SmsCodeService, { type CheckOutcome, type SendCodeOutcome } from '#services/sms_code_service'

/**
 * Session key holding the number entered on /login (E.164), read by the
 * code and password steps. Like `auth.email`, it keeps the number out of
 * the URL.
 */
export const AUTH_PHONE_KEY = 'auth.phone'

/**
 * Session key holding the number whose texted code was right, while its
 * account still needs a password (see AuthEntryController.storeCode). Only
 * counts while it's also the number at AUTH_PHONE_KEY.
 */
export const PROVEN_PHONE_KEY = 'auth.phone_proven'

/** Session slot for the texted sign-in code. */
const SLOT = 'auth.phone_code'

/**
 * Seconds until the next code can be sent after the 1st, 2nd, 3rd...
 * one. Codes are counted over 24 hours from the first; the 10th starts a
 * 24-hour wait, after which the count is back to zero.
 */
const MINUTE = 60
const HOUR = 60 * MINUTE
const WAITS = [
  1 * MINUTE,
  2 * MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  ...Array<number>(5).fill(1 * HOUR), // 5th to 9th
  24 * HOUR,
]

/**
 * Signing in or up with a phone number: a code is texted to it, and
 * whoever brings the code back gets the account with that verified number,
 * or a new phone-only account (no email) if there's none.
 *
 * What happens is the same whether or not the number has an account, so
 * this never reveals who's signed up: the same text, the same next page.
 */
export default class PhoneLoginService {
  /**
   * Texts a code to `phone` (E.164), with a longer wait after each one
   * (WAITS). Waits are per network and number, so nobody can run up someone
   * else's; devices that know the number share one of their own.
   */
  static async sendCode(ctx: HttpContext, phone: string): Promise<SendCodeOutcome> {
    const requester = this.requester(ctx, phone)
    const gateKey = this.gateKey(requester)
    try {
      // Atomic, so two requests at once can't both send. Asking during a
      // wait doesn't count or make it longer.
      await this.gate().consume(gateKey)
    } catch (error) {
      if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return 'too_many'
      throw error
    }

    const outcome = await SmsCodeService.send(ctx.session, {
      slot: SLOT,
      phone,
      purpose: 'login',
      trusted: KnownPhone.isKnown(ctx, phone),
      data: null,
    })
    if (outcome === 'too_many') {
      // Strangers' texts to this number ran out: not this requester's doing.
      await this.gate().delete(gateKey)
      return outcome
    }
    const { consumed } = await limiter
      .use({ requests: WAITS.length, duration: 24 * HOUR })
      .increment(`phone_login_count:${requester}`)
    await this.gate().set(gateKey, 1, WAITS[Math.min(consumed, WAITS.length) - 1])
    return outcome
  }

  /** Seconds until this visitor can have `phone` texted again (0 when they can now). */
  static async resendAvailableIn(ctx: HttpContext, phone: string) {
    const own = await this.gate().availableIn(this.gateKey(this.requester(ctx, phone)))
    if (KnownPhone.isKnown(ctx, phone)) return own
    return Math.max(own, await SmsCodeService.strangersWait(phone))
  }

  private static requester(ctx: HttpContext, phone: string) {
    const who = KnownPhone.isKnown(ctx, phone) ? 'known' : networkOf(ctx.request.ip())
    return `${who}:${phone}`
  }

  /** Lets one text through, then stays shut until its wait is over. */
  private static gate() {
    return limiter.use({ requests: 1, duration: WAITS[0] })
  }

  private static gateKey(requester: string) {
    return `phone_login_wait:${requester}`
  }

  /** The number waiting for its code, if any (and not expired). */
  static pending(session: Session) {
    return SmsCodeService.pending(session, SLOT)?.phone ?? null
  }

  /**
   * Checks the code. If right, returns the account with that number,
   * making a phone-only one if needed.
   */
  static async verify(
    session: Session,
    code: string
  ): Promise<{ ok: true; user: User } | Extract<CheckOutcome<null>, { ok: false }>> {
    const result = await SmsCodeService.check<null>(session, SLOT, code)
    if (!result.ok) return result
    return { ok: true, user: await this.accountFor(result.phone) }
  }

  private static async accountFor(phone: string) {
    const existing = await User.findBy('phone', phone)
    if (existing) return existing
    try {
      // The number is proven, so it counts as verified like any added
      // number. Chats someone started with it are picked up at sign-in
      // (SignInService).
      return await User.create({ phone, email: null })
    } catch (error) {
      // Lost a race with another sign-in for the same number: use theirs.
      const winner = await User.findBy('phone', phone)
      if (winner) return winner
      throw error
    }
  }
}
