import { createHash, randomBytes } from 'node:crypto'
import { formatPhone } from '#shared/phone'
import { DateTime } from 'luxon'
import * as OTPAuth from 'otpauth'
import QRCode from 'qrcode'
import env from '#start/env'
import encryption from '@adonisjs/core/services/encryption'
import type { Session } from '@adonisjs/session'
import type User from '#models/user'
import SmsCodeService from '#services/sms_code_service'

const PERIOD = 30
const RECOVERY_CODE_COUNT = 8

/** Session slot for a two-factor code sent by text (sign-in, or a settings change). */
const SMS_SLOT = 'two_factor.sms_code'

/**
 * Optional two-factor authentication, with an authenticator app (TOTP),
 * text messages, or both. Either kind comes with recovery codes, which also
 * cover a text that never arrives (or a month's free texts running out).
 *
 * The TOTP secret is stored encrypted with APP_KEY. Recovery codes are
 * random, high-entropy strings, so a plain SHA-256 hash is enough to store
 * them.
 */
export default class TwoFactorService {
  /** A fresh base32 secret for enrollment. */
  static newSecret() {
    return new OTPAuth.Secret({ size: 20 }).base32
  }

  private static totp(user: User, secret: string) {
    return new OTPAuth.TOTP({
      issuer: env.get('MAIL_FROM_NAME', 'Chatter'),
      label: user.email ?? formatPhone(user.phone ?? ''),
      algorithm: 'SHA1',
      digits: 6,
      period: PERIOD,
      secret: OTPAuth.Secret.fromBase32(secret),
    })
  }

  /** QR code (SVG markup) and manual key to show while enrolling. */
  static async setupDetails(user: User, secret: string) {
    const qrSvg = await QRCode.toString(this.totp(user, secret).toString(), {
      type: 'svg',
      margin: 0,
    })
    // Groups of four are easier to type into an authenticator app.
    const manualKey = secret.match(/.{1,4}/g)!.join(' ')
    return { qrSvg, manualKey }
  }

  private static hashCode(code: string) {
    return createHash('sha256').update(code.trim().toLowerCase()).digest('hex')
  }

  /**
   * Checks a TOTP code against `secret`, allowing one step of clock drift
   * and rejecting any step at or before the last accepted one (replay).
   * Returns the accepted step, or null.
   */
  private static checkTotp(user: User, secret: string, code: string) {
    // `??` also covers a freshly created user, where the column is undefined.
    const lastStep = user.twoFactorLastStep ?? null
    const afterCounter = lastStep === null ? null : Number(lastStep)
    const delta = this.totp(user, secret).validate({
      token: code,
      window: 1,
      afterCounter,
    })
    if (delta === null) return null
    return Math.floor(Date.now() / 1000 / PERIOD) + delta
  }

  /**
   * Turns 2FA on once the user proves their app works with `code`.
   * Returns the plaintext recovery codes (shown once), or null for a bad code.
   */
  static async enable(user: User, secret: string, code: string) {
    const step = this.checkTotp(user, secret, code)
    if (step === null) return null

    const recoveryCodes = this.newRecoveryCodes(user)

    user.twoFactorSecret = encryption.encrypt(secret)
    user.twoFactorLastStep = step
    user.twoFactorEnabledAt = DateTime.now()
    await user.save()

    return recoveryCodes
  }

  /**
   * Checks a code at sign-in (or before a 2FA change): a 6-digit code from
   * the authenticator app or from the latest text (pass `session` for
   * that), or one of the recovery codes, which is used up.
   */
  static async verify(user: User, input: string, session?: Session) {
    if (!user.hasTwoFactor) return false
    const code = input.replace(/\s/g, '')

    if (/^\d{6}$/.test(code)) {
      if (user.hasAuthenticator && user.twoFactorSecret) {
        const secret = encryption.decrypt<string>(user.twoFactorSecret)
        const step = secret ? this.checkTotp(user, secret, code) : null
        if (step !== null) {
          user.twoFactorLastStep = step
          await user.save()
          return true
        }
      }
      return Boolean(
        session && user.hasSmsTwoFactor && (await this.checkTextedCode(session, user, code))
      )
    }

    const hashes: string[] = JSON.parse(user.twoFactorRecoveryCodes ?? '[]')
    const index = hashes.indexOf(this.hashCode(code))
    if (index === -1) return false

    hashes.splice(index, 1)
    user.twoFactorRecoveryCodes = JSON.stringify(hashes)
    await user.save()
    return true
  }

  /**
   * Replaces the recovery codes with a fresh set (stored hashed) and returns
   * the plaintext codes. The caller saves the user.
   */
  private static newRecoveryCodes(user: User) {
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => {
      const raw = randomBytes(5).toString('hex')
      return `${raw.slice(0, 5)}-${raw.slice(5)}`
    })
    user.twoFactorRecoveryCodes = JSON.stringify(codes.map((c) => this.hashCode(c)))
    return codes
  }

  /** New recovery codes; the old ones stop working. Returns them once. */
  static async regenerateRecoveryCodes(user: User) {
    const codes = this.newRecoveryCodes(user)
    await user.save()
    return codes
  }

  /**
   * Turns the authenticator app off and forgets its secret. Recovery codes
   * go too, unless text messages are still on.
   */
  static async disable(user: User) {
    user.twoFactorSecret = null
    user.twoFactorLastStep = null
    user.twoFactorEnabledAt = null
    if (!user.hasSmsTwoFactor) user.twoFactorRecoveryCodes = null
    await user.save()
  }

  /* ----------------------------- Text messages ----------------------------- */

  /**
   * Texts a sign-in code to the account's 2FA number. At most 5 an hour per
   * account, whoever is asking (and separately from codes for adding a
   * number, so pestering that number doesn't block signing in).
   */
  static sendTextedCode(session: Session, user: User) {
    return SmsCodeService.send(session, {
      slot: SMS_SLOT,
      phone: user.twoFactorPhone!,
      purpose: 'signin',
      trusted: true,
      limits: [{ key: `two_factor_sms:${user.id}`, requests: 5, duration: '1 hour' }],
      data: { userId: user.id },
    })
  }

  /** Whether a texted code for `user` is waiting (so the page can say so). */
  static textedCodePending(session: Session, user: User) {
    return SmsCodeService.pending<{ userId: number }>(session, SMS_SLOT)?.data.userId === user.id
  }

  private static async checkTextedCode(session: Session, user: User, code: string) {
    if (!this.textedCodePending(session, user)) return false
    const result = await SmsCodeService.check<{ userId: number }>(session, SMS_SLOT, code)
    return result.ok && result.data.userId === user.id && result.phone === user.twoFactorPhone
  }

  /**
   * Turns text-message 2FA on for a number already proven with a code.
   * Returns new recovery codes when the account had none (shown once),
   * else null (the existing ones still work).
   */
  static async enableSms(user: User, phone: string) {
    const recoveryCodes = user.twoFactorRecoveryCodes ? null : this.newRecoveryCodes(user)
    user.twoFactorPhone = phone
    await user.save()
    return recoveryCodes
  }

  /** Turns text messages off. Recovery codes go too, unless the app is still on. */
  static async disableSms(user: User) {
    user.twoFactorPhone = null
    if (!user.hasAuthenticator) user.twoFactorRecoveryCodes = null
    await user.save()
  }
}
