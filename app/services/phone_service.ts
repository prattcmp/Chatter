import type { HttpContext } from '@adonisjs/core/http'
import type { Session } from '@adonisjs/session'
import type User from '#models/user'
import { afterResponse } from '#services/after_response'
import ContactTakenService, { addLimits } from '#services/contact_taken_service'
import { isDuplicate } from '#services/database'
import KnownPhone from '#services/known_phone'
import { networkOf } from '#services/network'
import SmsCodeService from '#services/sms_code_service'

/** Session slot for the number being added and its code. */
const SLOT = 'phone.pending'

export type VerifyOutcome = 'verified' | 'wrong' | 'expired' | 'unavailable' | 'taken'

/**
 * Adding a phone number to your account. A number counts only once a code
 * texted to it comes back: whoever has it then receives chats addressed to
 * it, so claiming someone else's number must be impossible.
 *
 * A number on another account stays there, code or not. Every number is
 * texted a code and answered the same way, so asking says nothing about who
 * has an account; a taken one also gets a notice (ContactTakenService). Only
 * someone who brought the code back, and so has the number, is told on screen.
 */
export default class PhoneService {
  /** The number waiting for its code, if any (and not expired). */
  static pending(session: Session) {
    return SmsCodeService.pending(session, SLOT)?.phone ?? null
  }

  static cancel(session: Session) {
    SmsCodeService.forget(session, SLOT)
  }

  /** Texts a code to `phone` (E.164), to add it to `user`. */
  static async sendCode(ctx: HttpContext, user: User, phone: string) {
    const outcome = await this.textNumber(ctx, { slot: SLOT, phone, data: null })
    if (outcome === 'sent') this.tellOwner(ctx, user, phone)
    return outcome
  }

  /**
   * Tells `phone` that `user` wants to add it, if it's on another account.
   * Looked up only once the request is answered.
   */
  static tellOwner(ctx: HttpContext, user: User, phone: string) {
    afterResponse(ctx, 'phone_taken', async () => {
      if (await ContactTakenService.isTaken(user, 'phone', phone)) {
        await ContactTakenService.tellPhone(phone)
      }
    })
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
    return (await this.assign(user, result.phone)) ? 'verified' : 'taken'
  }

  /** Gives `user` the (verified) number. False, changing nothing, when another account has it. */
  static async assign(user: User, phone: string) {
    if (await ContactTakenService.isTaken(user, 'phone', phone)) return false
    const previous = user.phone
    user.phone = phone
    try {
      await user.save()
      return true
    } catch (error) {
      // Another account got it in between.
      if (!isDuplicate(error)) throw error
      user.phone = previous
      return false
    }
  }

  static async remove(user: User) {
    user.phone = null
    await user.save()
  }
}
