import type { HttpContext } from '@adonisjs/core/http'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import MailAccountVacation from '#models/mail/mail_account_vacation'
import MailSettings from '#models/mail/mail_settings'
import { vacationValidator } from '#validators/mail/message'

type Reply = {
  enabled: boolean
  startsAt: DateTime | null
  endsAt: DateTime | null
  subject: string | null
  body: string | null
  contactsOnly: boolean
}

const json = (reply: Reply) => ({
  enabled: reply.enabled,
  startsAt: reply.startsAt?.toISO() ?? null,
  endsAt: reply.endsAt?.toISO() ?? null,
  subject: reply.subject ?? '',
  body: reply.body ?? '',
  contactsOnly: reply.contactsOnly,
})

const fromSettings = (settings: MailSettings): Reply => ({
  enabled: settings.vacationEnabled,
  startsAt: settings.vacationStartsAt,
  endsAt: settings.vacationEndsAt,
  subject: settings.vacationSubject,
  body: settings.vacationBody,
  contactsOnly: settings.vacationContactsOnly,
})

/**
 * The vacation auto-reply's settings (app/services/mail/vacation_service.ts):
 * the one for all Always on mailboxes, and a mailbox's own, which takes its
 * place for that mailbox while it's on.
 */
export default class VacationController {
  async show({ auth }: HttpContext) {
    return { vacation: json(fromSettings(await MailSettings.for(auth.getUserOrFail().id))) }
  }

  async update(ctx: HttpContext) {
    const settings = await MailSettings.for(ctx.auth.getUserOrFail().id)
    const reply = await this.read(ctx)
    if (!reply) return
    settings.merge({
      vacationEnabled: reply.enabled,
      vacationStartsAt: reply.startsAt,
      vacationEndsAt: reply.endsAt,
      vacationSubject: reply.subject,
      vacationBody: reply.body,
      vacationContactsOnly: reply.contactsOnly,
    })
    await settings.save()
    return { vacation: json(fromSettings(settings)) }
  }

  /** One mailbox's own. Never set: off, and it has the one for all of them. */
  async showMailbox({ auth, params }: HttpContext) {
    const account = await this.account(auth.getUserOrFail().id, params.id)
    const own = await MailAccountVacation.findBy('mailAccountId', account.id)
    const none = { enabled: false, startsAt: null, endsAt: null, subject: null, body: null }
    return { vacation: json(own ?? { ...none, contactsOnly: false }) }
  }

  async updateMailbox(ctx: HttpContext) {
    const account = await this.account(ctx.auth.getUserOrFail().id, ctx.params.id)
    const reply = await this.read(ctx)
    if (!reply) return
    const own =
      (await MailAccountVacation.findBy('mailAccountId', account.id)) ??
      new MailAccountVacation().merge({ mailAccountId: account.id })
    await own.merge(reply).save()
    return { vacation: json(own) }
  }

  private account(userId: number, id: unknown) {
    return MailAccount.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }

  /** What was asked for, checked. Null: it said what's wrong. */
  private async read({ request, response }: HttpContext): Promise<Reply | null> {
    const input = await request.validateUsing(vacationValidator)
    const time = (value: string | null | undefined) => {
      if (!value) return null
      const at = DateTime.fromISO(value)
      return at.isValid ? at : undefined
    }
    const startsAt = time(input.startsAt)
    const endsAt = time(input.endsAt)
    const refuse = (field: string, message: string) => {
      response.unprocessableEntity({ errors: [{ field, message }] })
      return null
    }
    if (startsAt === undefined || endsAt === undefined) {
      return refuse('startsAt', 'Check the dates.')
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return refuse('endsAt', 'The end has to be after the start.')
    }
    if (input.enabled && !input.body?.trim()) {
      return refuse('body', 'Write the message people get back.')
    }
    return {
      enabled: input.enabled,
      // Turned on with no start: from now (mail already here isn't answered).
      startsAt: startsAt ?? (input.enabled ? DateTime.now() : null),
      endsAt,
      subject: input.subject?.trim() || null,
      body: input.body ?? null,
      contactsOnly: input.contactsOnly ?? false,
    }
  }
}
