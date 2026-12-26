import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import MailDeviceService from '#services/mail/mail_device_service'
import { readyMail } from '#services/mail/ready_mail'
import SessionVersionService from '#services/session_version_service'
import { mailDeviceValidator } from '#validators/mail/message'

/** Mail that's on the iPhone before the app opens (mobile/ios/App/App/MailInBackground.swift). */
export default class ReadyController {
  /**
   * This phone's key, when the app opens signed in. None for a sign-in that
   * doesn't stay ("Keep me signed in" off): mail mustn't outlast it.
   */
  async keep(ctx: HttpContext) {
    const { renew, website } = await ctx.request.validateUsing(mailDeviceValidator)
    if (website) {
      return { allowed: true, key: await MailDeviceService.forWebsite(ctx.auth.getUserOrFail()) }
    }
    if (!SessionVersionService.isRemembered(ctx)) {
      await MailDeviceService.forgetCurrent(ctx)
      return { allowed: false, key: null }
    }
    const key = await MailDeviceService.keep(ctx, ctx.auth.getUserOrFail(), renew ?? false)
    return { allowed: true, key }
  }

  /** The mail itself, for the phone whose key this is. 401 tells it to delete what it has. */
  async show({ request, response }: HttpContext) {
    const device = await MailDeviceService.fromRequest(request)
    if (!device || device.website)
      return response.unauthorized({ error: 'This phone is signed out.' })

    const body = JSON.stringify(await readyMail(device.userId))
    // The same as last time: nothing to send.
    const etag = `"${createHash('sha256').update(body).digest('base64url')}"`
    response.header('ETag', etag)
    response.header('Cache-Control', 'private, no-store')
    if (request.header('if-none-match') === etag) return response.status(304).send(null)
    response.type('application/json')
    return response.send(body)
  }
}
