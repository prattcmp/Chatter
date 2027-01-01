import type { HttpContext } from '@adonisjs/core/http'
import KnownPhone from '#services/known_phone'
import PhoneService from '#services/phone_service'
import SessionVersionService from '#services/session_version_service'
import { phoneCodeValidator, phoneValidator } from '#validators/user'
import { formatPhone, isUnsupportedPhone, normalizePhone } from '#shared/phone'

/**
 * Settings → Phone number. Adding one texts a code to it; the number is
 * saved only once that code comes back (see PhoneService).
 */
export default class PhoneController {
  async show({ auth, session }: HttpContext) {
    const user = auth.getUserOrFail()
    const pending = PhoneService.pending(session)
    return {
      phone: user.phone ? formatPhone(user.phone) : null,
      pendingPhone: pending ? formatPhone(pending) : null,
    }
  }

  async sendCode(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    const { phone: typed } = await request.validateUsing(phoneValidator)
    const phone = normalizePhone(typed, 'US')
    if (!phone) {
      session.flashInputErrors({
        phone: isUnsupportedPhone(typed, 'US')
          ? 'Only US and Canadian numbers can be added for now.'
          : 'Enter a 10-digit number, like (555) 123-4567.',
      })
      return response.redirect().back()
    }
    const outcome = await PhoneService.sendCode(ctx, user, phone)
    if (outcome !== 'sent') {
      session.flashInputErrors({
        phone:
          outcome === 'too_many'
            ? 'Too many codes went to that number. Try again later.'
            : "We can't text codes right now. Try again later.",
      })
      return response.redirect().back()
    }
    return response.redirect().toRoute('phone.show')
  }

  async verify(ctx: HttpContext) {
    const { request, response, session, auth } = ctx
    const user = auth.getUserOrFail()
    const { code } = await request.validateUsing(phoneCodeValidator)
    const outcome = await PhoneService.verify(session, user, code)
    if (outcome === 'wrong' || outcome === 'unavailable') {
      session.flashInputErrors({
        code:
          outcome === 'wrong'
            ? 'That code is not right. Check the text and try again.'
            : "We couldn't check that code. Try again in a moment.",
      })
      return response.redirect().back()
    }
    if (outcome === 'expired') {
      session.flashInputErrors({ phone: 'That code expired. Send a new one.' })
      return response.redirect().toRoute('phone.show')
    }
    if (outcome === 'taken') {
      // Not a field's error: the next page asks for a number, in another form.
      session.flash(
        'error',
        'This phone number is already attached to an account. Remove it there or delete that account, then try again.'
      )
      return response.redirect().toRoute('phone.show')
    }
    KnownPhone.remember(ctx, user.phone)
    // The number signs in to the account now, so like a password change,
    // every other session is signed out (and their sign-in links cancelled).
    await SessionVersionService.bump(ctx, user)
    session.flash('success', 'Phone number added.')
    return response.redirect().toRoute('security.show')
  }

  /** Back to entering a number (a typo, or the text never came). */
  async cancel({ response, session }: HttpContext) {
    PhoneService.cancel(session)
    return response.redirect().toRoute('phone.show')
  }

  async destroy(ctx: HttpContext) {
    const { response, session, auth } = ctx
    const user = auth.getUserOrFail()
    // A phone-only account signs in with its number: removing it would
    // leave no way back in. (Changing it is fine.)
    if (!user.email) {
      session.flash(
        'error',
        'Your number is how you sign in, so it can be changed but not removed.'
      )
      return response.redirect().toRoute('security.show')
    }
    await PhoneService.remove(user)
    await SessionVersionService.bump(ctx, user)
    session.flash('success', 'Phone number removed.')
    return response.redirect().toRoute('security.show')
  }
}
