import { RECOVERY_CODES_PAGE, showPage } from '#services/client_request'
import TwoFactorService from '#services/two_factor_service'
import MagicLinkService from '#services/magic_link_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'
import PasswordAuthService from '#services/password_auth_service'
import E2eeService from '#services/e2ee_service'
import E2eeUnlockMethod from '#models/e2ee_unlock_method'
import db from '@adonisjs/lucid/services/db'
import { changePasswordValidator, confirmValidator, twoFactorCodeValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { formatPhone } from '#shared/phone'
import SmsCodeService from '#services/sms_code_service'
import SmsService from '#services/sms_service'

/** Session slot for a code texted to confirm it's you (phone-only accounts). */
const CONFIRM_TEXT_SLOT = 'confirm.sms_code'

/** Session key for the secret being enrolled, until the user confirms a code. */
const PENDING_SECRET_KEY = 'two_factor.pending_secret'

/**
 * Settings → Security: the password and authenticator-app 2FA.
 */
export default class SecurityController {
  async show({ auth, session }: HttpContext) {
    const user = auth.getUserOrFail()
    return {
      email: user.email,
      passwordId: user.passwordId,
      phone: user.phone ? formatPhone(user.phone) : null,
      hasPassword: user.hasPassword,
      hasTwoFactor: user.hasTwoFactor,
      hasAuthenticator: user.hasAuthenticator,
      smsTwoFactorPhone: user.twoFactorPhone ? formatPhone(user.twoFactorPhone) : null,
      canText: SmsService.available,
      textSent: TwoFactorService.textedCodePending(session, user),
      challenges: {
        change: user.hasPassword ? await PasswordAuthService.issue(session, 'change') : null,
        set: await PasswordAuthService.issue(session, 'set'),
      },
    }
  }

  /**
   * Making a new encryption recovery key. Everything happens in the browser
   * (the master key never reaches the server); this only renders the page,
   * behind a recent confirmation like other security changes.
   */
  async recoveryKey() {
    return {}
  }

  /**
   * Sets a first password, or changes it. Changing requires the current
   * password, so someone at an unlocked computer can't take over the account.
   *
   * `forgot`: the user lost the current password. It needs the "confirm it's
   * you" step itself within the last few minutes (a texted code, an emailed
   * link or a 2FA code); unlike the rest of this route, a recent sign-in
   * doesn't count. Without it, an account whose only password was forgotten
   * could never set a new one.
   *
   * The password-wrapped copy of the encryption master key belongs to the old
   * password, so it's replaced (when this browser re-wrapped it for the new
   * one) or deleted, never left stale. A forgotten password can't re-wrap
   * anything, so its copy is always deleted: the keys still open with a
   * passkey or the recovery key, and the server never learns either.
   */
  async updatePassword(ctx: HttpContext) {
    const { request, auth, response, session } = ctx
    const user = auth.getUserOrFail()
    const { currentSignature, forgot, newKey, proof, unlockMethod } =
      await request.validateUsing(changePasswordValidator)

    // Skipping the current password takes the "confirm it's you" step itself:
    // the sign-in this route otherwise accepts could be the owner's, at a
    // computer they've walked away from. Checked first, so no nonce is spent.
    if (forgot && user.hasPassword && !SessionVersionService.isExplicitlyConfirmed(ctx)) {
      session.put(INTENDED_KEY, '/settings/security')
      return response.redirect().withQs({ forgot: '1' }).toRoute('security.confirm')
    }

    // Check both nonces (each is single use, whatever the outcome).
    const currentOk =
      !user.hasPassword ||
      forgot === true ||
      (await PasswordAuthService.check(
        session,
        'change',
        user.passwordId,
        user.loginPublicKey,
        currentSignature
      ))
    const newOk = await PasswordAuthService.checkNewKey(session, user.passwordId, newKey, proof)
    if (!currentOk) {
      session.flashInputErrors({ currentPassword: 'Your current password is incorrect.' })
      return response.redirect().back()
    }
    if (!newOk || (unlockMethod && unlockMethod.kind !== 'password')) {
      session.flashInputErrors({ password: 'That took too long. Try again.' })
      return response.redirect().back()
    }

    // Looked up first: SQLite has one connection, which the transaction holds.
    const keepUnlock =
      unlockMethod && !forgot && (await E2eeService.identityOf(user.id)) ? unlockMethod : null
    await db.transaction(async (trx) => {
      user.useTransaction(trx)
      PasswordAuthService.setKey(user, newKey)
      await user.save()
      await E2eeUnlockMethod.query({ client: trx })
        .where('userId', user.id)
        .where('kind', 'password')
        .delete()
      if (keepUnlock) await E2eeService.insertUnlockMethod(user, keepUnlock, trx)
    })
    // Sign out every other session; this one stays signed in.
    await SessionVersionService.bump(ctx, user)

    session.flash('success', 'Password saved.')
    return response.redirect().toRoute('security.show')
  }

  /**
   * Starts enrollment: a new secret (kept in the session until confirmed)
   * shown as a QR code and a manual key.
   */
  async setupTwoFactor({ auth, session, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.hasAuthenticator) {
      return response.redirect().toRoute('security.show')
    }

    const secret = TwoFactorService.newSecret()
    session.put(PENDING_SECRET_KEY, secret)

    return await TwoFactorService.setupDetails(user, secret)
  }

  /**
   * Confirms enrollment with a code from the app, then shows the recovery
   * codes. They are only ever shown here, once.
   */
  async enableTwoFactor(ctx: HttpContext) {
    const { request, auth, session, response } = ctx
    const user = auth.getUserOrFail()
    const secret: string | undefined = session.get(PENDING_SECRET_KEY)
    if (!secret || user.hasAuthenticator) {
      return response.redirect().toRoute('security.show')
    }

    const { code } = await request.validateUsing(twoFactorCodeValidator)
    const recoveryCodes = await TwoFactorService.enable(user, secret, code)
    if (!recoveryCodes) {
      session.flashInputErrors({ code: 'That code is not valid. Try again.' })
      return response.redirect().back()
    }

    session.forget(PENDING_SECRET_KEY)
    await SessionVersionService.bump(ctx, user)
    return showPage(response, RECOVERY_CODES_PAGE, { recoveryCodes })
  }

  /**
   * Turns the authenticator app off. Requires a current code (or a recovery
   * code), so a stolen session alone can't remove it.
   */
  async disableTwoFactor(ctx: HttpContext) {
    const { request, auth, session, response } = ctx
    const user = auth.getUserOrFail()
    const { code } = await request.validateUsing(twoFactorCodeValidator)

    if (!user.hasAuthenticator || !(await TwoFactorService.verify(user, code, session))) {
      session.flashInputErrors({ code: 'That code is not valid. Try again.' })
      return response.redirect().back()
    }

    await TwoFactorService.disable(user)
    await SessionVersionService.bump(ctx, user)
    session.flash(
      'success',
      user.hasSmsTwoFactor ? 'Authenticator app removed.' : 'Two-factor authentication is off.'
    )
    return response.redirect().toRoute('security.show')
  }

  /**
   * Issues new recovery codes (the old ones stop working). Requires a valid
   * code, like turning 2FA off.
   */
  async regenerateRecoveryCodes(ctx: HttpContext) {
    const { request, auth, session, response } = ctx
    const user = auth.getUserOrFail()
    const { code } = await request.validateUsing(twoFactorCodeValidator)

    if (!user.hasTwoFactor || !(await TwoFactorService.verify(user, code, session))) {
      session.flashInputErrors({ code: 'That code is not valid. Try again.' })
      return response.redirect().back()
    }

    const recoveryCodes = await TwoFactorService.regenerateRecoveryCodes(user)
    await SessionVersionService.bump(ctx, user)
    return showPage(response, RECOVERY_CODES_PAGE, { recoveryCodes })
  }

  /**
   * "Confirm it's you", shown before a security change when the last sign-in
   * or confirmation is more than a few minutes old. Offers whatever the
   * account has: its password, an authenticator code, or an emailed link.
   */
  async confirm({ auth, session, request }: HttpContext) {
    const user = auth.getUserOrFail()
    return {
      // Reached to replace a forgotten password: don't lead with the password.
      forgot: request.input('forgot') === '1',
      email: user.email,
      passwordId: user.passwordId,
      // No email to send a link to: a code texted to the account's number.
      canText: !user.email && Boolean(user.phone) && SmsService.available,
      textSent:
        Boolean(user.phone) &&
        SmsCodeService.pending(session, CONFIRM_TEXT_SLOT)?.phone === user.phone,
      hasPassword: user.hasPassword,
      hasTwoFactor: user.hasAuthenticator,
      challenge: user.hasPassword ? await PasswordAuthService.issue(session, 'confirm') : null,
    }
  }

  async storeConfirm(ctx: HttpContext) {
    const { request, auth, session, response } = ctx
    const user = auth.getUserOrFail()
    const { signature, code } = await request.validateUsing(confirmValidator)

    const confirmed =
      (user.hasPassword &&
        signature !== undefined &&
        (await PasswordAuthService.check(
          session,
          'confirm',
          user.passwordId,
          user.loginPublicKey,
          signature
        ))) ||
      (user.hasTwoFactor && code !== undefined && (await TwoFactorService.verify(user, code))) ||
      (code !== undefined && (await this.textedCodeMatches(session, user.phone, code)))

    if (!confirmed) {
      session.flashInputErrors({ password: "That didn't match. Try again." })
      return response.redirect().back()
    }

    SessionVersionService.markConfirmed(ctx)
    const intended: string | undefined = session.pull(INTENDED_KEY)
    const sameSite = intended?.startsWith('/') && !intended.startsWith('//')
    return intended && sameSite
      ? response.redirect(intended)
      : response.redirect().toRoute('security.show')
  }

  /**
   * Emails a sign-in link. Using it signs in again, which counts as
   * confirming, and returns to the intended page (in any browser).
   */
  async sendConfirmLink({ auth, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!user.email) return response.redirect().toRoute('security.confirm')
    await MagicLinkService.send(user.email, 'confirm', user, {
      redirectTo: session.get(INTENDED_KEY),
    })
    MagicLinkService.rememberRequest(session, user.email)
    // Not the signed-out "check your inbox" page: that one is guest-only.
    return response.redirect().toRoute('security.confirm_link_sent')
  }

  /** "Check your inbox" for the confirm-by-email flow, while signed in. */
  async confirmLinkSent({ auth, response }: HttpContext) {
    const { email } = auth.getUserOrFail()
    if (!email) return response.redirect().toRoute('security.confirm')
    return {
      email,
      resendIn: await MagicLinkService.resendAvailableIn(email),
    }
  }

  /**
   * "Text me a code" on the confirm step, for accounts with no email to
   * send a link to. The code goes to the account's own verified number.
   */
  async sendConfirmText({ auth, response, session }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.email || !user.phone || !SmsService.available) {
      return response.redirect().toRoute('security.confirm')
    }
    const outcome = await SmsCodeService.send(session, {
      slot: CONFIRM_TEXT_SLOT,
      phone: user.phone,
      purpose: 'signin',
      trusted: true,
      limits: [{ key: `confirm_text:${user.id}`, requests: 5, duration: '1 hour' }],
      data: null,
    })
    if (outcome !== 'sent') {
      session.flash(
        'error',
        outcome === 'too_many'
          ? 'Too many codes sent. Wait a while and try again.'
          : "We couldn't text a code right now. Try again later."
      )
    }
    return response.redirect().toRoute('security.confirm')
  }

  /** Whether `code` is the one texted to the account's own number. */
  private async textedCodeMatches(
    session: HttpContext['session'],
    phone: string | null,
    code: string
  ) {
    if (!phone || SmsCodeService.pending(session, CONFIRM_TEXT_SLOT)?.phone !== phone) return false
    const result = await SmsCodeService.check(session, CONFIRM_TEXT_SLOT, code)
    return result.ok
  }
}
