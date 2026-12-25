import type { HttpContext } from '@adonisjs/core/http'
import TrustedSender from '#models/mail/trusted_sender'
import { trustedSenderValidator } from '#validators/mail/message'

/** Senders whose pictures from elsewhere are always shown (Settings → General). */
export default class TrustedSendersController {
  async index({ auth }: HttpContext) {
    const rows = await TrustedSender.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('address')
    return { senders: rows.map((row) => row.address) }
  }

  async store({ auth, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { address } = await request.validateUsing(trustedSenderValidator)
    await TrustedSender.firstOrCreate({ userId, address }, { userId, address })
    return response.created({ address })
  }

  async destroy({ auth, request }: HttpContext) {
    const { address } = await trustedSenderValidator.validate({ address: request.input('address') })
    await TrustedSender.query()
      .where('userId', auth.getUserOrFail().id)
      .where('address', address)
      .delete()
    return { deleted: true }
  }
}
