import type { HttpContext } from '@adonisjs/core/http'
import MailComposer from 'nodemailer/lib/mail-composer'
import { formatAddress } from '#shared/mail/addresses'
import Message from '#models/mail/message'
import MailAccount from '#models/mail/mail_account'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { SendFailedError } from '#services/mail/mail_errors'
import MailSeal from '#services/mail/mail_seal'
import { inviteFile, inviteOf } from '#services/mail/message_presenter'
import { inviteReply, type InviteAnswer } from '#shared/mail/ical'
import { itemKeysValidator, rsvpValidator } from '#validators/mail/message'

const ANSWERED: Record<InviteAnswer, string> = {
  accepted: 'Accepted',
  tentative: 'Tentatively accepted',
  declined: 'Declined',
}

/**
 * Meeting invites that come by mail (an .ics file, as Google Calendar,
 * Outlook and Apple Calendar send them): answering them, and the event as
 * a file to add to a calendar app.
 */
export default class InvitesController {
  /** Yes, maybe or no: a reply the organizer's calendar understands (iTIP REPLY). */
  async rsvp({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const message = await this.find(user.id, params.id)
    const { keys } = await request.validateUsing(itemKeysValidator)
    await MailSeal.release(message, keys)
    await MailSeal.openFiles(message, { some: true })
    const invite = inviteOf(message)
    if (!invite || invite.method !== 'REQUEST' || !invite.organizer) {
      return response.unprocessableEntity({ error: 'This message has no invite to answer.' })
    }
    const { response: answer } = await request.validateUsing(rsvpValidator)

    const accounts = await MailAccount.query().where('userId', user.id)
    const account = accounts.find((a) => a.id === message.mailAccountId && a.canSend) ?? null
    if (!account) {
      throw new SendFailedError(
        'the account it came to has no outgoing (SMTP) server. Add one in Settings → Email → Accounts.'
      )
    }
    const from = account.sender(user.fullName)
    // Answer as the guest the invite names, if it names one of your addresses.
    const mine = new Set(
      [from.address, ...accounts.map((a) => a.emailAddress)]
        .filter(Boolean)
        .map((a) => a!.toLowerCase())
    )
    const attendee = invite.attendees.find((a) => mine.has(a.address)) ?? {
      name: from.name,
      address: from.address.toLowerCase(),
    }

    const verb = ANSWERED[answer]
    const raw = await new MailComposer({
      from: formatAddress(from),
      to: formatAddress({ name: invite.organizer.name, address: invite.organizer.address }),
      subject: `${verb}: ${invite.summary || message.subject}`,
      text: `${attendee.name || attendee.address} ${verb.toLowerCase()} this invitation.`,
      icalEvent: { method: 'REPLY', content: inviteReply(invite, attendee, answer) },
      inReplyTo: message.messageId ?? undefined,
    })
      .compile()
      .build()
    await MailDeliveryService.deliverRaw(account, from, [invite.organizer], raw)

    message.inviteResponse = answer
    await message.save()
    return { response: answer }
  }

  /** The event, to open in (or add to) a calendar app. (The app has its own, for mail kept encrypted.) */
  async ics({ auth, params, response }: HttpContext) {
    const message = await this.find(auth.getUserOrFail().id, params.id)
    const file = inviteFile(message.attachments)
    if (!file || file.sealKey) return response.notFound({ error: 'No invite here.' })
    response.header('Content-Type', 'text/calendar; charset=utf-8')
    response.header('Content-Disposition', 'attachment; filename="invite.ics"')
    return response.send(Buffer.from(file.content))
  }

  private find(userId: number, id: unknown) {
    return Message.query()
      .where('userId', userId)
      .where('id', Number(id))
      .preload('attachments')
      .firstOrFail()
  }
}
