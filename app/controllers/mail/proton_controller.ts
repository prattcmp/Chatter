import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import env from '#start/env'
import MailAccount from '#models/mail/mail_account'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import ProtonBridgeService, { ProtonLoginError } from '#services/mail/proton_bridge_service'
import { accountJson } from '#controllers/mail/accounts_controller'
import LocalMailMode from '#services/local_mail_mode'

const beginValidator = vine.create({
  username: vine.string().trim().minLength(1).maxLength(254),
  password: vine.string().minLength(1).maxLength(1000),
})

const adoptValidator = vine.create({
  secrets: vine.object({ auth: vine.object({}).allowUnknownProperties(), keyPass: vine.string() }),
  state: vine
    .object({ primaryEmail: vine.string().email().maxLength(254) })
    .allowUnknownProperties(),
  bridgePassword: vine.string().minLength(16).maxLength(200),
})

const continueValidator = vine.create({
  humanVerified: vine.boolean().optional(),
  totp: vine.string().trim().maxLength(20).optional(),
  mailboxPassword: vine.string().maxLength(1000).optional(),
})

/**
 * Adding a Proton Mail account to the Email tab: signing in to Proton
 * through the bridge in this server, a step at a time (password, then if
 * Proton asks its human check on verify.proton.me, then a 2FA code, then in
 * two-password mode the mailbox password). The passwords
 * are used once, to log in and unlock the keys, and not kept.
 */
export default class ProtonController {
  private refuse(ctx: HttpContext, error: unknown) {
    if (error instanceof ProtonLoginError)
      return ctx.response.unprocessableEntity({ error: error.message })
    throw error
  }

  async begin(ctx: HttpContext) {
    if (!ProtonBridgeService.enabled)
      return ctx.response.notFound({ error: 'Proton Mail isn’t offered here.' })
    if (MailSealing.mustChoose(ctx.request.input('alwaysOn'))) {
      return ctx.response.conflict(NOT_CHOSEN)
    }
    if (ctx.request.input('encrypted') && !(await MailSealing.on(ctx.auth.getUserOrFail().id))) {
      return ctx.response.conflict(NOT_ENCRYPTED)
    }
    const { username, password } = await ctx.request.validateUsing(beginValidator)
    try {
      const result = await ProtonBridgeService.begin(
        ctx.auth.getUserOrFail().id,
        username,
        password
      )
      return this.reply(result)
    } catch (error) {
      return this.refuse(ctx, error)
    }
  }

  async continue(ctx: HttpContext) {
    const input = await ctx.request.validateUsing(continueValidator)
    try {
      const result = await ProtonBridgeService.continue(
        ctx.auth.getUserOrFail().id,
        ctx.params.loginId,
        input
      )
      return this.reply(result)
    } catch (error) {
      return this.refuse(ctx, error)
    }
  }

  async cancel({ auth, params }: HttpContext) {
    await ProtonBridgeService.cancel(auth.getUserOrFail().id, params.loginId)
    return { cancelled: true }
  }

  /**
   * POST /api/mail/proton/adopt, in local mail mode only: an account the
   * desktop app's earlier bridge had signed in (desktop/src/engine.ts brings
   * them over once), kept as it was. Not while Proton Mail isn't offered:
   * that would sign the account in to Proton again (409, and the app keeps
   * the account for when it is).
   */
  async adopt({ auth, request, response }: HttpContext) {
    if (!LocalMailMode.enabled) return response.notFound({ error: 'Not served here.' })
    if (!ProtonBridgeService.enabled) {
      return response.conflict({ error: 'Proton Mail isn’t offered here.' })
    }
    const input = await request.validateUsing(adoptValidator)
    const account = await ProtonBridgeService.adopt(auth.getUserOrFail().id, {
      secrets: input.secrets as never,
      state: input.state as never,
      bridgePassword: input.bridgePassword,
    })
    return { account: accountJson(account) }
  }

  /**
   * How to use the bridge from your own mail app, when this server offers
   * that (a public host with TLS): the servers, the login and the bridge password.
   */
  async mailApps({ auth, params, response }: HttpContext) {
    const account = await MailAccount.query()
      .where('userId', auth.getUserOrFail().id)
      .where('id', Number(params.id))
      .where('provider', 'proton')
      .firstOrFail()
    // The desktop app's mail engine: this computer's mail apps reach the bridge on loopback.
    if (LocalMailMode.enabled) {
      const security = 'None (this computer only)'
      return {
        imap: { ...ProtonBridgeService.localImap(), security },
        smtp: { ...ProtonBridgeService.localSmtp(), security },
        username: account.emailAddress,
        password: account.imapPassword,
      }
    }
    const endpoints = ProtonBridgeService.publicEndpoints()
    if (!endpoints)
      return response.notFound({
        error: 'This server doesn’t offer the bridge to other mail apps.',
      })
    const host = new URL(env.get('APP_URL')).hostname
    return {
      imap: { host, port: endpoints.imapPort, security: 'SSL/TLS' },
      smtp: { host, port: endpoints.smtpPort, security: 'SSL/TLS' },
      username: account.emailAddress,
      password: account.imapPassword,
    }
  }

  private reply(result: {
    loginId: string
    step: string
    verifyUrl: string | null
    account: MailAccount | null
  }) {
    return {
      loginId: result.step === 'done' ? null : result.loginId,
      step: result.step,
      verifyUrl: result.verifyUrl,
      account: result.account ? accountJson(result.account) : null,
    }
  }
}
