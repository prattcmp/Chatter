import type { HttpContext } from '@adonisjs/core/http'
import AddressProofService from '#services/address_proof_service'
import { AnonymousError } from '#services/anonymous'
import DefaultUserService from '#services/default_user_service'
import E2eeService, { DEVICE_HEADER } from '#services/e2ee_service'
import FrontDoorService from '#services/front_door_service'
import PassService from '#services/pass_service'
import { passesValidator, proofValidator } from '#validators/anonymous'
import { ackValidator } from '#validators/chat'

/**
 * The signed-in side of anonymous chat: getting passes and a contact card,
 * and picking up invitations. Everything after that goes through
 * AnonymousGatewayMiddleware, without an account.
 */
export default class FrontDoorController {
  private refuse(ctx: HttpContext) {
    if (!DefaultUserService.isActive()) return false
    ctx.response.forbidden({ error: 'Chat needs sign-in enabled' })
    return true
  }

  async passKey(ctx: HttpContext) {
    if (this.refuse(ctx)) return
    return PassService.publicKey()
  }

  async passes(ctx: HttpContext) {
    if (this.refuse(ctx)) return
    const { keyId, blinded } = await ctx.request.validateUsing(passesValidator)
    try {
      return { signatures: await PassService.issue(ctx.auth.getUserOrFail(), keyId, blinded) }
    } catch (error) {
      if (error instanceof AnonymousError) {
        return ctx.response.status(error.status).send({ error: error.code })
      }
      throw error
    }
  }

  async card(ctx: HttpContext) {
    if (this.refuse(ctx)) return
    return { card: FrontDoorService.card(ctx.auth.getUserOrFail()) }
  }

  /** Settings → Messages: stops every contact card handed out so far. */
  async turnOffCards(ctx: HttpContext) {
    if (this.refuse(ctx)) return
    return { cardVersion: await FrontDoorService.turnOffCards(ctx.auth.getUserOrFail()) }
  }

  private async device(ctx: HttpContext) {
    const device = await E2eeService.currentDevice(
      ctx.auth.getUserOrFail(),
      ctx.request.header(DEVICE_HEADER)
    )
    if (!device) {
      ctx.response.status(428).send({ error: 'This browser needs to unlock encryption first' })
    }
    return device
  }

  async invitations(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return
    return {
      invitations: await FrontDoorService.waiting(device),
      requests: ctx.auth.getUserOrFail().messageRequests,
      // Cards kept from an earlier version no longer work: the browser drops them.
      cardVersion: ctx.auth.getUserOrFail().cardVersion,
      proofKey: AddressProofService.publicKey(),
    }
  }

  /** Signed and forgotten: nothing about this request is kept. */
  async proof(ctx: HttpContext) {
    if (this.refuse(ctx)) return
    const { key } = await ctx.request.validateUsing(proofValidator)
    return { proof: AddressProofService.issue(ctx.auth.getUserOrFail(), key) }
  }

  async ack(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return
    const { ids } = await ctx.request.validateUsing(ackValidator)
    await FrontDoorService.ack(device, ids)
    return { ok: true }
  }
}
