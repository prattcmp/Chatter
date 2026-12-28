import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import MailAccount from '#models/mail/mail_account'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import MailSyncService from '#services/mail/mail_sync_service'
import { runInBackground } from '#services/mail/background'
import MailOAuthService, {
  NONCE_COOKIE,
  NotConnectedError,
  OAUTH_PROVIDERS,
} from '#services/mail/mail_oauth_service'
import type { OAuthProvider } from '#models/mail/mail_account'
import { appChallenge, handbackPath, handbackPort } from '#services/app_sign_in_service'
import { accountJson } from '#controllers/mail/accounts_controller'
import vine from '@vinejs/vine'
import { escapeHtml, plainPage } from '#services/plain_page'

const claimValidator = vine.create({
  token: vine.string().regex(/^[\w-]{20,100}$/),
  verifier: vine.string().regex(/^[\w-]{43,128}$/),
})

const CLIENTS = ['web', 'ios', 'desktop'] as const
type Client = (typeof CLIENTS)[number]

const escape = escapeHtml

/** One of this flow's pages in the browser, looking like the app (services/plain_page.ts). */
function page(
  ctx: HttpContext,
  title: string,
  body: string,
  actions: { label: string; href: string; secondary?: boolean }[] = []
) {
  return plainPage(ctx, { title, body, actions })
}

/**
 * "Connect Gmail", "Connect Microsoft 365" and "Connect Yahoo Mail" in Settings → Email.
 *
 * The app asks for a ticket (start), then opens /go with it in a browser:
 * the page itself on the web, the sign-in sheet on iOS, the default
 * browser on the desktop (providers refuse to sign in inside an app's
 * WebView). /go sends that browser to the provider with a cookie nonce, so
 * only the browser that started can finish.
 *
 * A ticket link sent by someone else mustn't attach your mailbox to their
 * account. On the web the page is signed in to Chatter, so that's checked
 * directly. The iOS and desktop apps send a challenge (PKCE-style): the
 * result goes back to the app that holds its verifier (claim), so the
 * browser goes straight to the provider. Anything else (a ticket opened in
 * another browser) is asked first which account it's connecting to.
 */
export default class MailOAuthController {
  private provider({ params, response }: HttpContext): OAuthProvider | null {
    const provider = params.provider
    if (!MailOAuthService.isProvider(provider) || !MailOAuthService.enabled().includes(provider)) {
      response.notFound({ error: 'This provider isn’t set up on this server.' })
      return null
    }
    return provider
  }

  /** POST /api/mail/oauth/:provider/start → where to open the browser. */
  async start(ctx: HttpContext) {
    const provider = this.provider(ctx)
    if (!provider) return
    // Without that word it can only be signed in to again, one that's Always on already.
    const alwaysOn = ctx.request.input('alwaysOn') === true
    if (MailSealing.mustChoose(alwaysOn)) {
      const already = await MailAccount.query()
        .where('userId', ctx.auth.getUserOrFail().id)
        .where('provider', provider)
        .first()
      if (!already) return ctx.response.conflict(NOT_CHOSEN)
    }
    if (ctx.request.input('encrypted') && !(await MailSealing.on(ctx.auth.getUserOrFail().id))) {
      return ctx.response.conflict(NOT_ENCRYPTED)
    }
    const client = (CLIENTS as readonly string[]).includes(ctx.request.input('client'))
      ? (ctx.request.input('client') as Client)
      : 'web'
    // The apps' results go back to them (claim); the website's are saved where it is.
    const challenge = client === 'web' ? null : appChallenge(ctx.request.input('challenge'))
    // The desktop app's port on 127.0.0.1 for the handback, if it listens for one.
    const handback = challenge ? handbackPort(ctx.request.input('handback')) : null
    const ticket = MailOAuthService.ticket(
      ctx.auth.getUserOrFail().id,
      provider,
      challenge,
      handback,
      alwaysOn
    )
    const url = new URL(`/mail/oauth/${provider}/go`, env.get('APP_URL'))
    url.searchParams.set('ticket', ticket)
    url.searchParams.set('client', client)
    return { url: url.toString() }
  }

  /** GET /mail/oauth/:provider/go?ticket=… → the provider's sign-in. */
  async go(ctx: HttpContext) {
    const { request, response, auth } = ctx
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    const provider = this.provider(ctx)
    if (!provider) return
    const ticket = MailOAuthService.readTicket(String(request.input('ticket') ?? ''), provider)
    if (!ticket) {
      response.type('html')
      return response.badRequest(
        page(ctx, 'This link has expired', '<p>Start again from Settings → Email in Chatter.</p>')
      )
    }
    const signedIn = await auth.check().then(() => auth.user?.id ?? null)
    // With sign-in off there's one account here, so no one else's to attach to.
    const only = DefaultUserService.isActive() ? await DefaultUserService.find() : null
    const single = only?.id === ticket.u
    const sameSession = single || signedIn === ticket.u
    // An app's ticket needs no question: only that app can claim the result.
    if (!sameSession && !ticket.c && request.input('confirm') !== '1') {
      const owner = await User.find(ticket.u)
      const who = owner?.email ?? owner?.fullName ?? 'a Chatter account'
      const next = new URL(request.completeUrl(true))
      next.searchParams.set('confirm', '1')
      response.type('html')
      return response.send(
        page(
          ctx,
          `Connect ${OAUTH_PROVIDERS[provider].label} to Chatter?`,
          `<p>The mailbox you choose next will be connected to the Chatter account <strong>${escape(who)}</strong>, ` +
            `which can then read and send its mail.</p>` +
            `<p>Only continue if that's your account and you started this from Chatter.</p>`,
          [{ label: 'Continue', href: next.toString() }]
        )
      )
    }
    const { url, nonce } = MailOAuthService.authorization(ticket, sameSession)
    response.cookie(NONCE_COOKIE, nonce, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: '15m',
      path: '/mail/oauth',
    })
    response.encryptedCookie(`${NONCE_COOKIE}_client`, String(request.input('client') ?? 'web'), {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: '15m',
      path: '/mail/oauth',
    })
    return response.redirect().withQs(false).toPath(url)
  }

  /** GET /mail/oauth/:provider/callback → the account, made or updated. */
  async callback(ctx: HttpContext) {
    const { request, response } = ctx
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    const provider = this.provider(ctx)
    if (!provider) return
    const client = (request.encryptedCookie(`${NONCE_COOKIE}_client`) as Client | null) ?? 'web'
    response.clearCookie(NONCE_COOKIE)
    response.clearCookie(`${NONCE_COOKIE}_client`)
    const label = OAUTH_PROVIDERS[provider].label
    response.type('html')

    if (request.input('error')) {
      const why = String(request.input('error_description') ?? 'The sign-in was cancelled.')
      return this.notConnected(ctx, provider, client, why)
    }
    const state = MailOAuthService.readState(
      String(request.input('state') ?? ''),
      provider,
      request.cookie(NONCE_COOKIE)
    )
    if (!state || !request.input('code')) {
      return response.badRequest(
        page(
          ctx,
          'This sign-in can’t be finished here',
          '<p>Start again from Settings → Email, in the same browser.</p>'
        )
      )
    }
    // Started from the iOS or desktop app: handed back to it, to claim with its verifier.
    if (state.c) {
      try {
        const connected = await MailOAuthService.exchange(state, String(request.input('code')))
        const token = MailOAuthService.park(state, connected)
        return response.redirect().withQs(false).toPath(handbackPath(token, state.h))
      } catch (error) {
        logger.warn({ err: error, provider }, 'Connecting a mail account failed')
        return this.notConnected(ctx, provider, client, (error as Error).message)
      }
    }
    let account
    try {
      account = await MailOAuthService.connect(state, String(request.input('code')))
    } catch (error) {
      logger.warn({ err: error, provider }, 'Connecting a mail account failed')
      return this.notConnected(ctx, provider, client, (error as Error).message)
    }
    runInBackground(`first sync of mail account ${account.id}`, () => MailSyncService.sync(account))

    if (state.w && client === 'web') {
      return response
        .redirect()
        .withQs(false)
        .toPath(`/settings/email/accounts?connected=${provider}`)
    }
    // The iOS sign-in sheet closes on this path (AppSignInController).
    if (client === 'ios')
      return response.redirect().withQs(false).toPath('/auth/app-callback?mail=connected')
    return response.send(
      page(
        ctx,
        `${label} is connected`,
        `<p>${escape(account.emailAddress ?? '')} now syncs with Chatter. You can close this tab and go back to the app.</p>`
      )
    )
  }

  /**
   * Signing in at the provider didn't work, and why. For Gmail there's
   * another way in, with an app password (GmailMailService): on the
   * website, a button straight to it; in the apps, where to find it.
   */
  private notConnected(ctx: HttpContext, provider: OAuthProvider, client: Client, why: string) {
    const label = OAUTH_PROVIDERS[provider].label
    let body = `<p>${escape(why)}</p>`
    const actions: { label: string; href: string }[] = []
    if (provider === 'google') {
      body +=
        '<p>You can still connect Gmail with an app password: one Google makes just for Chatter, ' +
        'once 2-Step Verification is on for your Google Account.</p>'
      if (client === 'web') {
        actions.push({
          label: 'Use an app password',
          href: '/settings/email/accounts?gmail=app-password',
        })
      } else {
        body += '<p>Go back to Chatter, choose Gmail again, then Use an app password.</p>'
      }
    }
    return ctx.response.send(page(ctx, `${label} wasn’t connected`, body, actions))
  }

  /**
   * POST /api/mail/oauth/claim {token, verifier} → the account. The app that
   * started a connection picks up its result (see MailOAuthService.park).
   */
  async claim({ auth, request, response }: HttpContext) {
    const { token, verifier } = await request.validateUsing(claimValidator)
    const account = await MailOAuthService.claim(auth.getUserOrFail().id, token, verifier).catch(
      (error) => {
        if (error instanceof NotConnectedError) return error
        throw error
      }
    )
    if (account instanceof NotConnectedError) return response.conflict({ error: account.message })
    if (!account) {
      return response.notFound({ error: 'This sign-in expired. Connect the account again.' })
    }
    runInBackground(`first sync of mail account ${account.id}`, () => MailSyncService.sync(account))
    return { account: accountJson(account) }
  }
}
