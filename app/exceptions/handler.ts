import app from '@adonisjs/core/services/app'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { errors as shieldErrors } from '@adonisjs/shield'
import { formatWait } from '#shared/wait'
import { wantsJson } from '#services/client_request'
import { NoRecipientsError, NoSenderError, SendFailedError } from '#services/mail/mail_errors'
import { MailSealedError } from '#services/mail/mail_seal'

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = !app.inProduction

  /**
   * Report every 4xx as well as 5xx. AdonisJS ignores 400/401/422,
   * route 404s, HttpExceptions and aborted requests by default;
   * report() logs 4xx at `warn` and 5xx at `error`.
   */
  protected ignoreStatuses: number[] = []
  protected ignoreExceptions = []

  /**
   * Extra fields for error logs. The default adds `x-request-id`, which
   * duplicates the `request_id` already on every ctx.logger entry.
   */
  protected context(_ctx: HttpContext) {
    return {}
  }

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    /**
     * Rate limits hit from the app say how long to wait, as a toast. Every
     * client gets the 429 with Retry-After.
     */
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS && wantsJson(ctx.request)) {
      const { availableIn } = error.response
      ctx.response.header('Retry-After', String(availableIn))
      return ctx.response.tooManyRequests({
        flash: { error: `Too many attempts. Try again in ${formatWait(availableIn)}.` },
      })
    }
    /**
     * Shield sends a stale CSRF token back to the previous page. The app
     * gets a 403 it can explain (its token refreshes with every response).
     */
    if (error instanceof shieldErrors.E_BAD_CSRF_TOKEN && wantsJson(ctx.request)) {
      return ctx.response.forbidden({
        // Lets the app retry once with the fresh token this response carries.
        code: 'E_BAD_CSRF_TOKEN',
        flash: { error: 'This page was open too long. Try again.' },
      })
    }
    // Email: nobody to send to, nothing to send from, or the mail server refused it.
    if (error instanceof NoRecipientsError) {
      return ctx.response.unprocessableEntity({ errors: [{ field: 'to', message: error.message }] })
    }
    if (error instanceof NoSenderError) {
      return ctx.response.unprocessableEntity({
        errors: [{ field: 'from', message: error.message }],
      })
    }
    if (error instanceof SendFailedError) {
      return ctx.response.badGateway({ error: error.message })
    }
    // Mail kept encrypted: the app didn't send the message's key, or has an old one.
    if (error instanceof MailSealedError) {
      return ctx.response.conflict({ code: error.code, error: error.message })
    }
    return super.handle(error, ctx)
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
