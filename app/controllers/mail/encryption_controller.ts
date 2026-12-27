import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { E2eeError } from '#services/e2ee_service'
import MailSealing from '#services/mail/mail_sealing'
import { b64, hybridSig } from '#validators/e2ee'

const mailKeyValidator = vine.create({
  // X25519 (43 characters) and ML-KEM-1024 (2091), base64url. Lengths are checked with the signature.
  publicKey: vine.object({ x: b64(64), pq: b64(2200) }),
  signature: hybridSig(),
  replace: vine.boolean().optional(),
})

/** Mail kept so that only its owner's devices can read it (MailSealing). */
export default class MailEncryptionController {
  async show({ auth }: HttpContext) {
    return { encryption: await MailSealing.status(auth.getUserOrFail().id) }
  }

  /** From here on, mail is sealed to this key; what's here already, in the background. */
  async update({ auth, request, response }: HttpContext) {
    const input = await request.validateUsing(mailKeyValidator)
    try {
      return { encryption: await MailSealing.turnOn(auth.getUserOrFail(), input) }
    } catch (error) {
      if (error instanceof E2eeError) {
        return response.status(error.status).send({ error: error.message })
      }
      throw error
    }
  }
}
