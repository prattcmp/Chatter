import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import SmsService from '#services/sms_service'

/**
 * Settings that only work by texting a code (adding a phone number, text
 * message two-factor) go back to Settings → Security while texting is off
 * (SMS_ENABLED=false, or no provider in production).
 */
export default class SmsEnabledMiddleware {
  async handle({ response, session }: HttpContext, next: NextFn) {
    if (!SmsService.available) {
      session.flash('error', 'Text messages are turned off on this server.')
      return response.redirect().toRoute('security.show')
    }
    return next()
  }
}
