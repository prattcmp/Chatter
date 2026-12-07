import { transact } from '#services/database'
import type { HttpContext } from '@adonisjs/core/http'
import type { Session } from '@adonisjs/session'
import User from '#models/user'
import KnownPhone from '#services/known_phone'
import { networkOf } from '#services/network'
import SmsCodeService from '#services/sms_code_service'

/** Session slot for the number being added and its code. */
const SLOT = 'phone.pending'

export type VerifyOutcome = 'verified' | 'wrong' | 'expired' | 'unavailable'

/**
 * Adding a phone number to your account. A number counts only once a code
 * texted to it comes back: whoever has it then receives chats addressed to
 * it, so claiming someone else's number must be impossible.
 *
 * A number verified on another account moves to this one, silently:
 * numbers get reassigned, and saying "that number is taken" would tell
 * anyone who has an account.
 */
export default class PhoneService {
  /** The number waiting for its code, if any (and not expired). */
  static pending(session: Session) {
    return SmsCodeService.pending(session, SLOT)?.phone ?? null
  }

  static cancel(session: Session) {
    SmsCodeService.forget(session, SLOT)
  }

  /** Texts a code to `phone` (E.164), to add it. */
  static sendCode(ctx: HttpContext, phone: string) {
    return this.textNumber(ctx, { slot: SLOT, phone, data: null })
  }

  /**
   * Texts a code for proving `phone` is yours, from Settings. Nothing about
   * the number's owner is checked or revealed. On a device that doesn't know
   * the number it may be anyone's, so one network gets only a few a day.
   */
  static textNumber<Data>(ctx: HttpContext, options: { slot: string; phone: string; data: Data }) {
    const { phone } = options
    const trusted = KnownPhone.isKnown(ctx, phone)
    return SmsCodeService.send(ctx.session, {
      ...options,
      purpose: 'code',
      trusted,
      limit: trusted
        ? { key: `phone_code:known:${phone}`, requests: 3, duration: '1 hour' }
        : {
            key: `phone_code:${networkOf(ctx.request.ip())}:${phone}`,
            requests: 3,
            duration: '24 hours',
          },
    })
  }

  /** Checks the code for the pending number, and adds it if right. */
  static async verify(session: Session, user: User, code: string): Promise<VerifyOutcome> {
    const result = await SmsCodeService.check(session, SLOT, code)
    if (!result.ok) return result.reason
    await this.assign(user, result.phone)
    return 'verified'
  }

  /** Gives `user` the (verified) number, taking it off any other account. */
  static async assign(user: User, phone: string) {
    await transact(async (trx) => {
      await User.query({ client: trx })
        .where('phone', phone)
        .whereNot('id', user.id)
        .update({ phone: null })
      user.useTransaction(trx)
      user.phone = phone
      await user.save()
    })
  }

  static async remove(user: User) {
    user.phone = null
    await user.save()
  }
}
