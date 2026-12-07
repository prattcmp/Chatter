import { type HttpContext } from '@adonisjs/core/http'
import { type NextFn } from '@adonisjs/core/types/http'

/**
 * Logs one line per HTTP request: method, URL, final status and duration.
 *
 * AdonisJS has no access log of its own. This runs after the static and
 * Vite middleware, so asset and HMR requests (which they answer without
 * calling next) are not logged.
 *
 * It listens for the Node response's "finish" event rather than logging
 * after `await next()`, so the status is the one actually sent, including
 * responses rendered by the exception handler.
 *
 * Secrets stay out of the log: a matched request is logged by its route
 * pattern (`/auth/magic/:token`, not the real token), and the query
 * string is always dropped (OAuth callbacks carry `?code=`).
 */
export default class RequestLoggerMiddleware {
  handle(ctx: HttpContext, next: NextFn) {
    const start = process.hrtime.bigint()
    const { request, response, logger } = ctx
    const method = request.method()

    response.response.once('finish', () => {
      const status = response.response.statusCode
      const durationMs = Number(process.hrtime.bigint() - start) / 1e6
      const url = ctx.route?.pattern ?? request.url(false)
      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info'

      logger.log(
        level,
        // Nested under `http` so pretty output can hide it (see config/logger.ts).
        { http: { method, url, status, durationMs: Math.round(durationMs) } },
        `${method} ${url} ${status} ${durationMs.toFixed(1)}ms`
      )
    })

    return next()
  }
}
