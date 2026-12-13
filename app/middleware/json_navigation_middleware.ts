import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { NEXT_HEADER, PAGE_HEADER, wantsJson } from '#services/client_request'

type Flash = { success?: string; error?: string }

/**
 * Turns the controllers' navigation (redirects, flashed toasts and field
 * errors) into JSON for the single-page app, so a controller still reads as
 * "show this toast and go to that page" either way:
 *
 * - a redirect becomes 200 with the client path in `X-Chatter-Next` and
 *   `{ flash? }` as the body;
 * - flashed field errors (`session.flashInputErrors`) become 422
 *   `{ errors: [{ field, message }] }`, the same shape VineJS sends;
 * - a flashed toast on any other JSON object is added as its `flash` key.
 *
 * Only requests that ask for JSON are changed. A plain form post (no JS)
 * still gets the redirect and the flash in the session. Runs inside the
 * session middleware, so the flash is taken before the session is saved and
 * never shows again on the next page.
 */
export default class JsonNavigationMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!wantsJson(ctx.request)) return next()

    // "Back" is the app's current page. A fetch from the iOS app's bundled
    // origin sends no useful Referer, so the app says where it is.
    const page = ctx.request.header(PAGE_HEADER)
    if (page?.startsWith('/') && !page.startsWith('//')) {
      ctx.request.request.headers.referer = page
    }

    await next()

    const { response, session } = ctx
    // A redirect leaves a text/plain type behind; the bodies below are JSON.
    const flashed = session.responseFlashMessages
    const flash: Flash = {}
    const success = flashed.get('success')
    const error = flashed.get('error')
    if (typeof success === 'string') flash.success = success
    if (typeof error === 'string') flash.error = error
    const inputErrors: Record<string, string[]> | undefined = flashed.get('inputErrorsBag')
    flashed.clear()

    if (inputErrors && Object.keys(inputErrors).length) {
      response.removeHeader('location')
      response.header('content-type', 'application/json; charset=utf-8')
      response.status(422).json({
        errors: Object.entries(inputErrors).flatMap(([field, messages]) =>
          messages.map((message) => ({ field, message }))
        ),
        ...(Object.keys(flash).length ? { flash } : {}),
      })
      return
    }

    const status = response.getStatus()
    const location = response.getHeader('location')
    if (status >= 300 && status < 400 && typeof location === 'string') {
      response.removeHeader('location')
      response.header(NEXT_HEADER, clientPath(location, ctx.request.host()))
      response.header('content-type', 'application/json; charset=utf-8')
      response.status(200).json(Object.keys(flash).length ? { flash } : {})
      return
    }

    const body = response.content?.[0]
    if (Object.keys(flash).length && body && typeof body === 'object' && !Array.isArray(body)) {
      response.content![0] = { ...body, flash }
    }
  }
}

/**
 * The redirect target as an app path. The app's own URLs are paths; a full
 * URL to this host (a Referer) is cut down to one; another site's URL stays
 * whole, for the app to leave to.
 */
function clientPath(location: string, host: string | null) {
  if (location.startsWith('/') && !location.startsWith('//')) return location
  try {
    const url = new URL(location)
    if (url.host === host || url.protocol === 'capacitor:') return `${url.pathname}${url.search}`
  } catch {
    // Not a URL: pass it on as it is.
  }
  return location
}
