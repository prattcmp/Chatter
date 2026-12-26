import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import User from '#models/user'
import DefaultUserService from '#services/default_user_service'
import MailSyncService from '#services/mail/mail_sync_service'
import { runInBackground } from '#services/mail/background'
import MailOAuthService, { NONCE_COOKIE, OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import type { OAuthProvider } from '#models/mail/mail_account'
import { appChallenge } from '#services/app_sign_in_service'
import { accountJson } from '#controllers/mail/accounts_controller'
import vine from '@vinejs/vine'

const claimValidator = vine.create({
  token: vine.string().regex(/^[\w-]{20,100}$/),
  verifier: vine.string().regex(/^[\w-]{43,128}$/),
})

const CLIENTS = ['web', 'ios', 'desktop'] as const
type Client = (typeof CLIENTS)[number]

const escape = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function page(title: string, body: string) {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width, initial-scale=1" />` +
    `<title>${escape(title)} · Chatter</title>` +
    `<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#1f2328}` +
    `a.button{display:inline-block;margin-top:1rem;padding:.6rem 1.1rem;border-radius:.5rem;background:#3d5afe;color:#fff;text-decoration:none}` +
    `@media (prefers-color-scheme:dark){body{background:#16181d;color:#e6e6e6}}</style></head>` +
    `<body><h1 style="font-size:1.3rem">${escape(title)}</h1>${body}</body></html>`
  )
}

/**
 * "Connect Gmail" / "Connect Microsoft 365" in Settings → Email.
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
    const client = (CLIENTS as readonly string[]).includes(ctx.request.input('client'))
      ? (ctx.request.input('client') as Client)
      : 'web'
    // The apps' results go back to them (claim); the website's are saved where it is.
    const challenge = client === 'web' ? null : appChallenge(ctx.request.input('challenge'))
    const ticket = MailOAuthService.ticket(ctx.auth.getUserOrFail().id, provider, challenge)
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
        page('This link has expired', '<p>Start again from Settings → Email in Chatter.</p>')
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
          `Connect ${OAUTH_PROVIDERS[provider].label} to Chatter?`,
          `<p>The mailbox you choose next will be connected to the Chatter account <strong>${escape(who)}</strong>, ` +
            `which can then read and send its mail.</p>` +
            `<p>Only continue if that's your account and you started this from Chatter.</p>` +
            `<a class="button" href="${escape(next.toString())}">Continue</a>`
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
      return response.send(
        page(
          `${label} wasn’t connected`,
          `<p>${escape(String(request.input('error_description') ?? 'The sign-in was cancelled.'))}</p>`
        )
      )
    }
    const state = MailOAuthService.readState(
      String(request.input('state') ?? ''),
      provider,
      request.cookie(NONCE_COOKIE)
    )
    if (!state || !request.input('code')) {
      return response.badRequest(
        page(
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
        return response.redirect().withQs(false).toPath(`/auth/app-callback?token=${token}`)
      } catch (error) {
        logger.warn({ err: error, provider }, 'Connecting a mail account failed')
        return response.send(
          page(`${label} wasn’t connected`, `<p>${escape((error as Error).message)}</p>`)
        )
      }
    }
    let account
    try {
      account = await MailOAuthService.connect(state, String(request.input('code')))
    } catch (error) {
      logger.warn({ err: error, provider }, 'Connecting a mail account failed')
      return response.send(
        page(`${label} wasn’t connected`, `<p>${escape((error as Error).message)}</p>`)
      )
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
        `${label} is connected`,
        `<p>${escape(account.emailAddress ?? '')} now syncs with Chatter. You can close this tab and go back to the app.</p>`
      )
    )
  }

  /**
   * POST /api/mail/oauth/claim {token, verifier} → the account. The app that
   * started a connection picks up its result (see MailOAuthService.park).
   */
  async claim({ auth, request, response }: HttpContext) {
    const { token, verifier } = await request.validateUsing(claimValidator)
    const account = await MailOAuthService.claim(auth.getUserOrFail().id, token, verifier)
    if (!account) {
      return response.notFound({ error: 'This sign-in expired. Connect the account again.' })
    }
    runInBackground(`first sync of mail account ${account.id}`, () => MailSyncService.sync(account))
    return { account: accountJson(account) }
  }
}
