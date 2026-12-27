import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import ProtonMail, {
  ProtonMailError,
  type SignInResult,
} from '#services/mail/proton_mail/proton_mail_service'
import { accountJson } from '#controllers/mail/accounts_controller'

const beginValidator = vine.create({
  username: vine.string().trim().minLength(1).maxLength(254),
  password: vine.string().minLength(1).maxLength(1000),
})

const continueValidator = vine.create({
  humanVerified: vine.boolean().optional(),
  totp: vine
    .string()
    .trim()
    .maxLength(20)
    .transform((code) => code.replace(/\s/g, ''))
    .optional(),
  mailboxPassword: vine.string().maxLength(1000).optional(),
})

/**
 * Connecting a Proton Mail account, or signing in to it again, a step at a
 * time: what's typed goes to Proton Mail Bridge on this server
 * (services/mail/proton_mail/), once, and is kept nowhere. Which steps come
 * is up to Proton.
 */
export default class ProtonMailController {
  async begin(ctx: HttpContext) {
    const { auth, request, response } = ctx
    const user = auth.getUserOrFail()
    if (!ProtonMail.enabled) {
      return response.notFound({ error: 'Proton Mail isn’t offered on this server.' })
    }
    if (MailSealing.mustChoose(request.input('alwaysOn'))) return response.conflict(NOT_CHOSEN)
    if (request.input('encrypted') && !(await MailSealing.on(user.id))) {
      return response.conflict(NOT_ENCRYPTED)
    }
    const { username, password } = await request.validateUsing(beginValidator)
    return this.answer(ctx, ProtonMail.begin(user.id, username, password))
  }

  async continue(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const input = await ctx.request.validateUsing(continueValidator)
    return this.answer(ctx, ProtonMail.continue(user.id, ctx.params.id, input))
  }

  async cancel({ auth, params }: HttpContext) {
    await ProtonMail.cancel(auth.getUserOrFail().id, params.id)
    return { cancelled: true }
  }

  private async answer({ response }: HttpContext, step: Promise<SignInResult>) {
    try {
      const { id, account, ...rest } = await step
      return {
        ...rest,
        loginId: rest.step === 'done' ? null : id,
        account: account ? accountJson(account) : null,
      }
    } catch (error) {
      if (!(error instanceof ProtonMailError)) throw error
      return response.unprocessableEntity({ error: error.message, over: error.over })
    }
  }
}
