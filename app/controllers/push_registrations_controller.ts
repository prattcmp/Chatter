import type { HttpContext } from '@adonisjs/core/http'
import PushService from '#services/push_service'
import { pushRegistrationValidator } from '#validators/push'

/**
 * The iOS app registers its APNs token after the keys are unlocked.
 */
export default class PushRegistrationsController {
  async store(ctx: HttpContext) {
    const { token } = await ctx.request.validateUsing(pushRegistrationValidator)
    await PushService.register(ctx, ctx.auth.getUserOrFail(), token)
    return ctx.response.noContent()
  }

  async destroy(ctx: HttpContext) {
    await PushService.unregisterCurrent(ctx)
    return ctx.response.noContent()
  }
}
