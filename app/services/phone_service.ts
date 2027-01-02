import { transact } from '#services/database'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import mail from '@adonisjs/mail/services/main'
import PhoneMovedNotification from '#mails/phone_moved_notification'
import SocialAccount from '#models/social_account'
import type { Session } from '@adonisjs/session'
import User from '#models/user'
import { addLimits } from '#services/contact_taken_service'
import KnownPhone from '#services/known_phone'
import { networkOf } from '#services/network'
import SmsCodeService from '#services/sms_code_service'

/** Session slot for the number being added and its code. */
const SLOT = 'phone.pending'

export type VerifyOutcome = 'verified' | 'wrong' | 'expired' | 'unavailable' | 'only_way_in'

/**
 * Adding a phone number to your account. A number counts only once a code
 * texted to it comes back: whoever has it then receives chats addressed to
 * it, so claiming someone else's number must be impossible.
 *
 * Every number is texted a code and answered the same way, so asking says
 * nothing about who has an account. A number verified on another account
 * moves to this one: numbers get reassigned, and the new owner of a number
 * couldn't do anything about an account they don't have. That account is
 * emailed, if it has an email. A number that's its only way in (no email,
 * password or social sign-in) stays put, or its owner would be locked out
 * without a word. Only someone who just proved the number learns that.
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
   * the number it may be anyone's, so it gets only a few a day.
   */
  static textNumber<Data>(ctx: HttpContext, options: { slot: string; phone: string; data: Data }) {
    const { phone } = options
    const trusted = KnownPhone.isKnown(ctx, phone)
    return SmsCodeService.send(ctx.session, {
      ...options,
      purpose: 'code',
      trusted,
      limits: trusted
        ? [{ key: `phone_code:known:${phone}`, requests: 3, duration: '1 hour' }]
        : addLimits(phone, networkOf(ctx.request.ip())),
    })
  }

  /** Checks the code for the pending number, and adds it if right. */
  static async verify(session: Session, user: User, code: string): Promise<VerifyOutcome> {
    const result = await SmsCodeService.check(session, SLOT, code)
    if (!result.ok) return result.reason
    return (await this.assign(user, result.phone)) ? 'verified' : 'only_way_in'
  }

  /** Whether `user` could still sign in without their phone number. */
  static async hasOtherWayIn(user: User) {
    if (user.hasPassword || (user.email && user.emailVerifiedAt)) return true
    return Boolean(await SocialAccount.findBy('userId', user.id))
  }

  /**
   * Gives `user` the (verified) number, taking it off any other account and
   * emailing that account. False, changing nothing, when the number is the
   * other account's only way in.
   */
  static async assign(user: User, phone: string) {
    const other = await User.query().where('phone', phone).whereNot('id', user.id).first()
    if (other && !(await this.hasOtherWayIn(other))) return false
    await transact(async (trx) => {
      await User.query({ client: trx })
        .where('phone', phone)
        .whereNot('id', user.id)
        .update({ phone: null })
      user.useTransaction(trx)
      user.phone = phone
      await user.save()
    })
    if (other?.email) {
      mail
        .sendLater(new PhoneMovedNotification(other.email, phone.slice(-2)))
        .catch((error) => logger.warn({ err: error }, 'Phone move notice not sent'))
    }
    return true
  }

  static async remove(user: User) {
    user.phone = null
    await user.save()
  }
}
