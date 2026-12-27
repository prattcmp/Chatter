import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import MailResponder from '#models/mail/mail_responder'
import { withImap } from '#services/mail/imap_connection'
import { mailServerProblem } from '#services/mail/plain_errors'

const MOST_DAYS = 90
const MOST = 20

const server = () =>
  vine.object({
    host: vine.string().trim().maxLength(255),
    port: vine.number().range([1, 65535]).withoutDecimals(),
    secure: vine.boolean(),
    user: vine.string().trim().maxLength(255),
    password: vine.string().maxLength(1000),
  })

const responderValidator = vine.create({
  address: vine.string().trim().toLowerCase().email().maxLength(254),
  name: vine.string().trim().maxLength(100).nullable().optional(),
  access: vine.object({ incoming: server(), outgoing: server() }),
  subject: vine.string().trim().maxLength(200).nullable().optional(),
  body: vine.string().trim().minLength(1).maxLength(10_000),
  startsAt: vine.string().maxLength(40),
  endsAt: vine.string().maxLength(40),
  /** They were told what this server gets for it, and said yes. */
  agreed: vine.literal(true),
})

const json = ({ id, address, subject, body, startsAt, endsAt, problem }: MailResponder) => ({
  ...{ id, address, subject: subject ?? '', body, problem },
  startsAt: startsAt.toISO(),
  endsAt: endsAt.toISO(),
})

/**
 * Vacation replies for Private mailboxes at a provider without its own
 * (MailResponders): the only time this server has such a mailbox's sign-in.
 */
export default class MailRespondersController {
  async index({ auth }: HttpContext) {
    const all = await MailResponder.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('address')
    return { responders: all.map(json) }
  }

  /** Turns one on, or changes it. The sign-in is tried first. */
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const input = await request.validateUsing(responderValidator)
    const startsAt = DateTime.fromISO(input.startsAt)
    const endsAt = DateTime.fromISO(input.endsAt)
    const wrong = (field: string, message: string) =>
      response.unprocessableEntity({ errors: [{ field, message }] })
    if (!startsAt.isValid || !endsAt.isValid || endsAt <= startsAt || endsAt <= DateTime.now()) {
      return wrong('endsAt', 'The end has to be after the start.')
    }
    if (endsAt > DateTime.now().plus({ days: MOST_DAYS })) {
      return wrong('endsAt', `It can last ${MOST_DAYS} days at most.`)
    }
    const { address, access, body, name = null, subject = null } = input
    const others = await MailResponder.query().where('userId', user.id).whereNot('address', address)
    if (others.length >= MOST) return wrong('address', 'That’s a lot of vacation replies.')
    const { incoming } = access
    const account = new MailAccount().fill({
      ...{ userId: user.id, provider: 'imap', emailAddress: address },
      ...{ imapHost: incoming.host, imapPort: incoming.port, imapSecure: incoming.secure },
      ...{ imapUsername: incoming.user, imapPassword: incoming.password },
    })
    try {
      await withImap(account, async (client) => client.noop())
    } catch (error) {
      const problem = mailServerProblem(error, 'incoming')
      return response.badGateway({ error: `Couldn’t sign in: ${problem}` })
    }
    const responder = await MailResponder.updateOrCreate(
      { userId: user.id, address },
      {
        ...{ name, access, subject, body, startsAt, endsAt, problem: null },
        // From here on: what's in the Inbox already isn't answered.
        ...{ uidValidity: null, lastUid: null, checkedAt: null },
      }
    )
    return response.created({ responder: json(responder) })
  }

  /** Off, and the sign-in gone. */
  async destroy({ auth, params }: HttpContext) {
    await MailResponder.query()
      .where('userId', auth.getUserOrFail().id)
      .where('id', Number(params.id))
      .delete()
    return { deleted: true }
  }
}
