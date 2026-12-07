import app from '@adonisjs/core/services/app'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import type { StatusPageRange, StatusPageRenderer } from '@adonisjs/core/types/http'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { formatWait } from '#shared/wait'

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
   * Status pages are used to display a custom HTML pages for certain error
   * codes. You might want to enable them in production only, but feel
   * free to enable them in development as well.
   */
  protected renderStatusPages = app.inProduction

  /**
   * Status pages is a collection of error code range and a callback
   * to return the HTML contents to send as a response.
   */
  protected statusPages: Record<StatusPageRange, StatusPageRenderer> = {
    '404': (_, { inertia }) => inertia.render('errors/not_found', {}),
    '500..599': (_, { inertia }) => inertia.render('errors/server_error', {}),
  }

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    /**
     * Rate limits hit from the app (Inertia requests) go back to the page
     * with a toast instead of a bare 429. Other clients still get the 429
     * with Retry-After.
     */
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS && ctx.request.header('x-inertia')) {
      ctx.session.flash(
        'error',
        `Too many attempts. Try again in ${formatWait(error.response.availableIn)}.`
      )
      return ctx.response.redirect().back()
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
