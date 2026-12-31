import { RECOVERY_CODES_PAGE, showPage } from '#services/client_request'
import type { HttpContext } from '@adonisjs/core/http'
import KnownPhone from '#services/known_phone'
import PhoneService from '#services/phone_service'
import SessionVersionService from '#services/session_version_service'
import SmsCodeService from '#services/sms_code_service'
import TwoFactorService from '#services/two_factor_service'
import {
  phoneCodeValidator,
  smsTwoFactorOffValidator,
  smsTwoFactorValidator,
} from '#validators/user'
import { formatPhone, isUnsupportedPhone, normalizePhone } from '#shared/phone'

/** Session slot for the number being set up and its code. */
const SETUP_SLOT = 'two_factor_sms.setup'
type SetupData = { shareForMessaging: boolean }

/**
 * Settings → Security → Text message codes: two-factor authentication by
 * text. Setting it up proves the number with a code (which can also add it
 * as the number people message you at, if you keep that checked). Turning it
 * off takes a current code, like the authenticator app.
 */
export default class TwoFactorSmsController {
  async show({ auth, session, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (user.hasSmsTwoFactor) return response.redirect().toRoute('security.show')
    const pending = SmsCodeService.pending<SetupData>(session, SETUP_SLOT)
    return {
      suggestedPhone: user.phone ? formatPhone(user.phone) : null,
      pendingPhone: pending ? formatPhone(pending.phone) : null,
    }
  }

  async sendCode(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    if (user.hasSmsTwoFactor) return response.redirect().toRoute('security.show')
    const { phone: typed, shareForMessaging } = await request.validateUsing(smsTwoFactorValidator)
    const phone = normalizePhone(typed, 'US')
    if (!phone) {
      session.flashInputErrors({
        phone: isUnsupportedPhone(typed, 'US')
          ? 'Only US and Canadian numbers can be used for now.'
          : 'Enter a 10-digit number, like (555) 123-4567.',
      })
      return response.redirect().back()
    }
    const outcome = await PhoneService.textNumber<SetupData>(ctx, {
      slot: SETUP_SLOT,
      phone,
      data: { shareForMessaging: shareForMessaging ?? false },
    })
    if (outcome !== 'sent') {
      session.flashInputErrors({
        phone:
          outcome === 'too_many'
            ? 'Too many codes went to that number. Try again later.'
            : "We can't text codes right now. Try again later, or use an authenticator app.",
      })
      return response.redirect().back()
    }
    if (shareForMessaging) PhoneService.tellOwner(ctx, user, phone)
    return response.redirect().toRoute('two_factor_sms.show')
  }

  /** The code came back: text messages are on (and the number shared, if chosen). */
  async verify(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    const { code } = await request.validateUsing(phoneCodeValidator)
    const result = await SmsCodeService.check<SetupData>(session, SETUP_SLOT, code)
    if (!result.ok) {
      if (result.reason !== 'expired') {
        session.flashInputErrors({
          code:
            result.reason === 'wrong'
              ? 'That code is not right. Check the text and try again.'
              : "We couldn't check that code. Try again in a moment.",
        })
        return response.redirect().back()
      }
      session.flashInputErrors({ phone: 'That code expired. Send a new one.' })
      return response.redirect().toRoute('two_factor_sms.show')
    }

    const recoveryCodes = await TwoFactorService.enableSms(user, result.phone)
    // Not shared when another account has it, which the number was told (see PhoneService).
    if (result.data.shareForMessaging && (await PhoneService.assign(user, result.phone))) {
      KnownPhone.remember(ctx, result.phone)
    }
    await SessionVersionService.bump(ctx, user)
    if (recoveryCodes) return showPage(response, RECOVERY_CODES_PAGE, { recoveryCodes })
    session.flash('success', 'Text message codes are on.')
    return response.redirect().toRoute('security.show')
  }

  async cancel({ response, session }: HttpContext) {
    SmsCodeService.forget(session, SETUP_SLOT)
    return response.redirect().toRoute('two_factor_sms.show')
  }

  /** Texts a code to the 2FA number, for turning text messages off. */
  async sendDisableCode({ response, session, auth }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!user.hasSmsTwoFactor) return response.redirect().toRoute('security.show')
    const outcome = await TwoFactorService.sendTextedCode(session, user)
    if (outcome === 'sent') session.flash('success', 'Code sent.')
    else session.flash('error', "We couldn't text a code. Use a recovery code instead.")
    return response.redirect().toRoute('security.show')
  }

  /** Turns text messages off, with a current code (texted, app or recovery). */
  async disable(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    const { smsCode } = await request.validateUsing(smsTwoFactorOffValidator)
    if (!user.hasSmsTwoFactor || !(await TwoFactorService.verify(user, smsCode, session))) {
      session.flashInputErrors({ smsCode: 'That code is not valid. Try again.' })
      return response.redirect().back()
    }
    await TwoFactorService.disableSms(user)
    await SessionVersionService.bump(ctx, user)
    session.flash('success', 'Text message codes are off.')
    return response.redirect().toRoute('security.show')
  }
}
