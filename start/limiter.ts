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
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { networkOf } from '#services/network'
import SignInService from '#services/sign_in_service'

type Throttle = (ctx: HttpContext, next: NextFn) => unknown

/** Runs two throttles one after the other; a request has to pass both. */
function both(first: Throttle, second: Throttle): Throttle {
  return (ctx, next) => first(ctx, () => second(ctx, next))
}

/**
 * Guessing limits keyed on "IP + account" stop one client, but guesses
 * spread over many IPs would each get their own allowance. These cap every
 * guess at one account, whatever the IP, on top of the per-IP limits. They're
 * generous so the real owner is rarely held up, and a held-up owner can
 * still sign in with an emailed link.
 */
const ACCOUNT_GUESSES_PER_HOUR = 30

function perAccount(name: string, keyOf: (ctx: HttpContext) => unknown) {
  return limiter.define(name, (ctx) => {
    const key = keyOf(ctx)
    if (key === undefined || key === null || key === '') return limiter.noLimit()
    return limiter
      .allowRequests(ACCOUNT_GUESSES_PER_HOUR)
      .every('1 hour')
      .usingKey(`account:${String(key)}`)
  })
}

/**
 * Limits how often magic links can be requested, per IP and email, so the
 * endpoints can't be used to flood someone's inbox.
 */
export const magicLinkThrottle = limiter.define('magic_link', (ctx) => {
  // The email comes from the form on /login, the session on /login/link
  // (or the number entered), or the signed-in user on the confirm-by-email link.
  const email = String(
    ctx.request.input('email') ??
      ctx.session?.get('auth.email') ??
      ctx.auth?.user?.email ??
      ctx.session?.get('auth.phone') ??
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
export const twoFactorThrottle = both(
  limiter.define('two_factor', (ctx) => {
    const userId = ctx.auth?.user?.id ?? SignInService.pendingUserId(ctx)
    return limiter.allowRequests(5).every('10 minutes').usingKey(`${ctx.request.ip()}:${userId}`)
  }),
  perAccount('two_factor_account', (ctx) => ctx.auth?.user?.id ?? SignInService.pendingUserId(ctx))
)

/**
 * Limits password attempts, per IP and account, so passwords can't be guessed.
 * The account is the email the sign-in step stored in the session.
 */
export const passwordThrottle = both(
  limiter.define('password', (ctx) => {
    const account = String(ctx.session?.get('auth.email') ?? ctx.session?.get('auth.phone') ?? '')
    return limiter.allowRequests(5).every('10 minutes').usingKey(`${ctx.request.ip()}:${account}`)
  }),
  perAccount('password_account', (ctx) =>
    String(ctx.session?.get('auth.email') ?? ctx.session?.get('auth.phone') ?? '')
      .trim()
      .toLowerCase()
  )
)

/**
 * Signing in with a phone number: code attempts per IP and number, on top of
 * five tries per code. (Texts are limited in PhoneLoginService.)
 */
export const phoneLoginCodeThrottle = both(
  limiter.define('phone_login_code', (ctx) => {
    return limiter
      .allowRequests(10)
      .every('10 minutes')
      .usingKey(`${networkOf(ctx.request.ip())}:${ctx.session?.get('auth.phone') ?? ''}`)
  }),
  perAccount('phone_login_code_account', (ctx) => ctx.session?.get('auth.phone'))
)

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
export const confirmThrottle = both(
  limiter.define('confirm', (ctx) => {
    return limiter
      .allowRequests(5)
      .every('10 minutes')
      .usingKey(`${ctx.request.ip()}:${ctx.auth?.user?.id ?? ''}`)
  }),
  perAccount('confirm_account', (ctx) => ctx.auth?.user?.id)
)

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
 * Asking to add an email or phone number, both counted together, per account
 * and per network: a network can have many accounts. (Each email and number
 * also has its own limits, see addLimits.) People do this once or twice, so
 * anything more is someone trying addresses that aren't theirs.
 */
export const addContactThrottle = both(
  limiter.define('add_contact_hour', (ctx) => {
    return limiter
      .allowRequests(5)
      .every('1 hour')
      .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
  }),
  both(
    limiter.define('add_contact_day', (ctx) => {
      return limiter
        .allowRequests(10)
        .every('24 hours')
        .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
    }),
    limiter.define('add_contact_network', (ctx) => {
      return limiter
        .allowRequests(20)
        .every('24 hours')
        .usingKey(`ip:${networkOf(ctx.request.ip())}`)
    })
  )
)

/**
 * Phone code attempts, per account and IP (on top of five tries per code).
 */
export const phoneVerifyThrottle = both(
  limiter.define('phone_verify', (ctx) => {
    return limiter
      .allowRequests(10)
      .every('10 minutes')
      .usingKey(`${ctx.request.ip()}:${ctx.auth?.user?.id ?? ''}`)
  }),
  perAccount('phone_verify_account', (ctx) => ctx.auth?.user?.id)
)

/**
 * Setting a username, per account. Each try can say whether a name is
 * taken, so this keeps anyone from checking names by the thousand.
 */
export const usernameThrottle = limiter.define('username', (ctx) => {
  return limiter
    .allowRequests(10)
    .every('10 minutes')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/**
 * Adding or changing a mail account, and unsubscribing, per account: each
 * has this server connect to an address someone typed or was sent.
 */
export const mailAccountThrottle = limiter.define('mail_account', (ctx) => {
  return limiter
    .allowRequests(30)
    .every('10 minutes')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/** Signing in to Proton Mail, per account: Proton counts tries against the whole server. */
export const protonSignInThrottle = limiter.define('proton_sign_in', (ctx) => {
  return limiter
    .allowRequests(20)
    .every('10 minutes')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/** Fetching mail, per account. The app asks every few minutes, and on Refresh. */
export const mailSyncThrottle = limiter.define('mail_sync', (ctx) => {
  return limiter
    .allowRequests(20)
    .every('1 minute')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/** The mail an iPhone keeps ready, per network: keys can't be guessed, so this only spares the server. */
export const mailReadyThrottle = limiter.define('mail_ready', (ctx) => {
  return limiter
    .allowRequests(120)
    .every('1 minute')
    .usingKey(`ip:${networkOf(ctx.request.ip())}`)
})

/** Opening a connection to a mail server for the website's page (TunnelController), per network. */
export const mailTunnelThrottle = limiter.define('mail_tunnel', (ctx) => {
  return limiter
    .allowRequests(60)
    .every('1 minute')
    .usingKey(`ip:${networkOf(ctx.request.ip())}`)
})

/** Reading a calendar link someone gave (subscribing, refreshing), per account. */
export const calendarLinkThrottle = limiter.define('calendar_link', (ctx) => {
  return limiter
    .allowRequests(30)
    .every('1 minute')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/** Offering calendars to people, per account, so nobody is swamped with invitations. */
export const calendarShareThrottle = limiter.define('calendar_share', (ctx) => {
  return limiter
    .allowRequests(30)
    .every('1 hour')
    .usingKey(`user:${ctx.auth?.user?.id ?? ctx.request.ip()}`)
})

/** Calendars read by other apps through their private address, per network. */
export const calendarFeedThrottle = limiter.define('calendar_feed', (ctx) => {
  return limiter
    .allowRequests(300)
    .every('1 minute')
    .usingKey(`ip:${networkOf(ctx.request.ip())}`)
})
