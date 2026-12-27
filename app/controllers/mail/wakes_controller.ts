import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { futureTime } from '#services/mail/scheduler'
import MailWakes from '#services/mail/mail_wakes'
import { b64 } from '#validators/e2ee'

const wakeValidator = vine.create({
  /** Random, and the only thing this server hears of the message. */
  id: b64(43).minLength(43),
  at: vine.string().maxLength(40),
})

/** Scheduled mail from Private mailboxes: when to wake its owner's phones (MailWakes). */
export default class MailWakesController {
  async store({ auth, request, response }: HttpContext) {
    const { id, at } = await request.validateUsing(wakeValidator)
    const due = futureTime(at)
    if (!due) return response.unprocessableEntity({ error: 'Pick a time in the future.' })
    if (!(await MailWakes.set(auth.getUserOrFail().id, id, due))) {
      return response.unprocessableEntity({ error: 'That’s a lot of scheduled mail.' })
    }
    return { set: true }
  }
}
