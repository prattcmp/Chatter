/*
|--------------------------------------------------------------------------
| Define HTTP limiters
|--------------------------------------------------------------------------
|
| The "limiter.define" method creates an HTTP middleware to apply rate
| limits on a route or a group of routes.
|
*/

import limiter from '@adonisjs/limiter/services/main'
import { networkOf } from '#services/network'
import SignInService from '#services/sign_in_service'

/**
 * Limits how often magic links can be requested, per IP and email, so the
 * endpoints can't be used to flood someone's inbox.
 */
export const magicLinkThrottle = limiter.define('magic_link', (ctx) => {
  // The email comes from the form on /login, the session on /login/link, or
  // the signed-in user on the confirm-by-email link.
  const email = String(
    ctx.request.input('email') ??
      ctx.session?.get('auth.email') ??
      ctx.auth?.user?.email ??
      `user:${ctx.auth?.user?.id ?? ''}`
  )
    .trim()
    .toLowerCase()

  return limiter.allowRequests(5).every('10 minutes').usingKey(`${ctx.request.ip()}:${email}`)
})

/**
 * Limits 2FA code attempts, per IP and account, so codes can't be guessed.
 * At sign-in the account is the one waiting for its code; on the Security
 * page it's the signed-in user.
 */
export const twoFactorThrottle = limiter.define('two_factor', (ctx) => {
  const userId = ctx.auth?.user?.id ?? SignInService.pendingUserId(ctx)
  return limiter.allowRequests(5).every('10 minutes').usingKey(`${ctx.request.ip()}:${userId}`)
})

/**
 * Limits password attempts, per IP and account, so passwords can't be guessed.
 * The account is the email the sign-in step stored in the session.
 */
export const passwordThrottle = limiter.define('password', (ctx) => {
  const account = String(ctx.session?.get('auth.email') ?? ctx.session?.get('auth.phone') ?? '')
  return limiter.allowRequests(5).every('10 minutes').usingKey(`${ctx.request.ip()}:${account}`)
})

/**
 * Signing in with a phone number: code attempts per IP and number, on top of
 * five tries per code. (Texts are limited in PhoneLoginService.)
 */
export const phoneLoginCodeThrottle = limiter.define('phone_login_code', (ctx) => {
  return limiter
    .allowRequests(10)
    .every('10 minutes')
    .usingKey(`${networkOf(ctx.request.ip())}:${ctx.session?.get('auth.phone') ?? ''}`)
})

/**
 * Caps link requests per IP across all emails, so one client can't send
 * links to many different inboxes by changing the email each time.
 */
export const magicLinkIpThrottle = limiter.define('magic_link_ip', (ctx) => {
  return limiter
    .allowRequests(20)
    .every('1 hour')
    .usingKey(`ip:${networkOf(ctx.request.ip())}`)
})

/**
 * Limits "confirm it's you" attempts (password or code) per IP and account.
 */
export const confirmThrottle = limiter.define('confirm', (ctx) => {
  return limiter
    .allowRequests(5)
    .every('10 minutes')
    .usingKey(`${ctx.request.ip()}:${ctx.auth?.user?.id ?? ''}`)
})

/**
 * Asking for anonymous passes, per user (on top of the daily allowance in
 * PassService). Signing them takes some work.
 */
export const passThrottle = limiter.define('passes', (ctx) => {
  return limiter
    .allowRequests(20)
    .every('1 minute')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/**
 * Limits the invite opt-out endpoints per IP. Keys are unguessable, so this
 * only stops someone filling the opt-out table with junk.
 */
export const inviteStopThrottle = limiter.define('invite_stop', (ctx) => {
  return limiter.allowRequests(20).every('10 minutes').usingKey(ctx.request.ip())
})

/**
 * Texting phone verification codes, per account (each number also has its
 * own limit, see PhoneService). Texts cost money and can annoy people.
 */
export const phoneCodeThrottle = limiter.define('phone_code', (ctx) => {
  return limiter
    .allowRequests(5)
    .every('1 hour')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/**
 * Phone code attempts, per account and IP (on top of five tries per code).
 */
export const phoneVerifyThrottle = limiter.define('phone_verify', (ctx) => {
  return limiter
    .allowRequests(10)
    .every('10 minutes')
    .usingKey(`${ctx.request.ip()}:${ctx.auth?.user?.id ?? ''}`)
})
