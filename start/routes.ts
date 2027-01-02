/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
| Every route is always registered so generated route types don't depend
| on the environment. Auth-only routes use `middleware.authEnabled()`,
| which responds 404 when auth is disabled.
|
| Flow: auth disabled → /start (name, first visit only) → app.
|       auth enabled  → /login (email or social) → [2FA code] →
|                       first sign-in only: /start (name) → /account/setup → app.
|
*/

import { middleware } from '#start/kernel'
import {
  addContactThrottle,
  confirmThrottle,
  magicLinkIpThrottle,
  magicLinkThrottle,
  passThrottle,
  passwordThrottle,
  phoneLoginCodeThrottle,
  twoFactorThrottle,
  inviteStopThrottle,
  phoneCodeThrottle,
  phoneVerifyThrottle,
  usernameThrottle,
} from '#start/limiter'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'

/**
 * Whether the app is up and can reach its database. deploy/release.sh waits
 * for this before keeping a new version.
 */
router
  .get('health', async ({ response }) => {
    try {
      await db.rawQuery('select 1')
      return response.ok({ status: 'ok' })
    } catch {
      return response.serviceUnavailable({ status: 'unavailable' })
    }
  })
  .as('health')

/**
 * Lets the iOS app use passkeys, its sign-in callback and universal links
 * for this domain (see WellKnownController).
 */
router
  .get('.well-known/apple-app-site-association', [controllers.WellKnown, 'appleAppSiteAssociation'])
  .as('well_known.aasa')

/**
 * What every screen of the app needs (who is signed in, how this server is
 * set up), fetched when it starts. Public: signed out, `user` is null.
 */
router.get('app-state', [controllers.AppState, 'show']).as('app_state.show')

/**
 * The name step, asked once per account. No route middleware: the
 * controller handles both modes (see StartController).
 */
router.get('start', [controllers.Start, 'create']).as('start.create')
router.post('start', [controllers.Start, 'store']).as('start.store')

/**
 * Sign-in, auth-enabled only, for signed-out visitors.
 */
router
  .group(() => {
    // Email or social. Throttled because submitting an email can send a magic link.
    router.get('login', [controllers.AuthEntry, 'create'])
    // Limited per email and, across all emails, per IP.
    router
      .post('login', [controllers.AuthEntry, 'store'])
      .use([magicLinkThrottle, magicLinkIpThrottle])

    // Password step, plus "email me a link instead".
    router.get('login/password', [controllers.Session, 'create'])
    // Throttled so passwords can't be guessed.
    router.post('login/password', [controllers.Session, 'store']).use(passwordThrottle)
    router
      .post('login/link', [controllers.Session, 'sendLink'])
      .as('session.send_link')
      .use([magicLinkThrottle, magicLinkIpThrottle])

    // Phone number instead of email: a texted code signs in or creates the
    // account. Limited across numbers per IP, and per IP and number
    // with growing waits (see PhoneLoginService).
    router
      .post('login/phone', [controllers.AuthEntry, 'storePhone'])
      .as('auth_entry.store_phone')
      .use(magicLinkIpThrottle)
    router.get('login/code', [controllers.AuthEntry, 'checkPhone']).as('auth_entry.check_phone')
    router
      .post('login/code', [controllers.AuthEntry, 'storeCode'])
      .as('auth_entry.store_code')
      .use(phoneLoginCodeThrottle)

    // 2FA code step for accounts that have it on.
    router.get('login/verify', [controllers.AuthEntry, 'verify']).as('auth_entry.verify')
    router
      .post('login/verify', [controllers.AuthEntry, 'storeVerify'])
      .as('auth_entry.store_verify')
      .use(twoFactorThrottle)
    // Text a sign-in code (limited per account in TwoFactorService).
    router.post('login/verify/text', [controllers.AuthEntry, 'sendText']).as('auth_entry.send_text')

    router
      .get('auth/check-email', [controllers.AuthEntry, 'checkEmail'])
      .as('auth_entry.check_email')

    // OAuth: send to the provider, then handle its redirect back.
    router.get('auth/:provider/redirect', [controllers.Social, 'redirect']).as('social.redirect')
    router.get('auth/:provider/callback', [controllers.Social, 'callback']).as('social.callback')

    // The iOS app's social sign-in (see AppSignInService): the sign-in sheet
    // starts on /app, ends on app-callback, then the WebView redeems the result.
    router.get('auth/:provider/app', [controllers.Social, 'appRedirect']).as('social.app_redirect')
    router.post('auth/app-handoff', [controllers.AppSignIn, 'handoff']).as('app_sign_in.handoff')
  })
  .use([middleware.authEnabled(), middleware.guest()])

/**
 * Where the iOS sheet or the desktop's browser hands a result back to the
 * app: a sign-in, or a Gmail/Microsoft 365 account connected (#74). Open to
 * any browser: one signed in to the website (guest() would send it away) and
 * with sign-in off too (a mail account still comes back). It only shows a
 * link with the token, which is useless without the app's verifier.
 */
router.get('auth/app-callback', [controllers.AppSignIn, 'callback']).as('app_sign_in.callback')

/**
 * Silencing invite emails (the link in one, for people without an account).
 * Public: whoever has the link can use it, signed in or not.
 */
router
  .group(() => {
    router.get('invites/stop/:key', [controllers.Invites, 'show']).as('invites.show')
    router.post('invites/stop/:key', [controllers.Invites, 'stop']).as('invites.stop')
    router.post('invites/stop/:key/resume', [controllers.Invites, 'resume']).as('invites.resume')
    // Mail apps' own unsubscribe button (RFC 8058); exempt from CSRF in config/shield.ts.
    router
      .post('invites/stop/:key/one-click', [controllers.Invites, 'oneClick'])
      .as('invites.one_click')
  })
  .use(inviteStopThrottle)

/**
 * Magic links work whether or not someone is already signed in (for
 * example, confirming from another tab). Opening one (GET) only shows a
 * "Continue" page; the POST from that page uses the token.
 */
router
  .group(() => {
    router.get('auth/magic/:token', [controllers.MagicLink, 'show']).as('magic_link.show')
    router.post('auth/magic/:token', [controllers.MagicLink, 'store']).as('magic_link.store')
  })
  .use(middleware.authEnabled())

/**
 * The app opens on chat. Outside the signed-in area, so signing in returns
 * to /chats itself, not here.
 */
router.on('/').redirect('chats')

/**
 * The operator's own Terms and Privacy Policy, if they've added them
 * (`chatter.legal` in config/chatter.ts). Public, signed in or not.
 */
router.get('terms', [controllers.LegalPages, 'terms']).as('legal.terms')
router.get('privacy', [controllers.LegalPages, 'privacy']).as('legal.privacy')

/**
 * Signed-in area. With auth disabled, the auth middleware logs in the
 * default user, so these work the same in both modes.
 */
router
  .group(() => {
    // Old bookmarks: the app now opens on chat.
    router.on('/dashboard').redirect('chats', {}, { status: 301 })

    // Chat (where sign-in leads). Chats themselves are at /m/*.
    router.get('chats', [controllers.Chats, 'index']).as('chats')

    /**
     * End-to-end encryption keys: identity and its wrapped backup, and
     * this browser's keys for receiving invitations.
     */
    router
      .group(() => {
        router.get('identity', [controllers.Encryption, 'identity']).as('e2ee.identity')
        router.put('identity', [controllers.Encryption, 'setIdentity']).as('e2ee.set_identity')
        // A one-time nonce for creating the account password during setup.
        router
          .post('password-challenge', [controllers.Encryption, 'passwordChallenge'])
          .as('e2ee.password_challenge')
        // Before a reset: confirm it's you first, so the detour loses nothing.
        router
          .post('confirm-check', [controllers.Encryption, 'confirmCheck'])
          .as('e2ee.confirm_check')
        router
          .post('unlock-methods', [controllers.Encryption, 'addUnlockMethod'])
          .as('e2ee.add_unlock_method')
        router
          .delete('unlock-methods/:id', [controllers.Encryption, 'deleteUnlockMethod'])
          .as('e2ee.delete_unlock_method')
        router
          .put('recovery-key', [controllers.Encryption, 'replaceRecoveryKey'])
          .as('e2ee.replace_recovery_key')
        router.get('devices', [controllers.Encryption, 'devices']).as('e2ee.devices')
        router
          .post('devices', [controllers.Encryption, 'registerDevice'])
          .as('e2ee.register_device')
        router
          .get('devices/current', [controllers.Encryption, 'currentDevice'])
          .as('e2ee.current_device')
        router
          .post('devices/current/prekeys', [controllers.Encryption, 'renewKeys'])
          .as('e2ee.renew_keys')
        router
          .delete('devices/:deviceId', [controllers.Encryption, 'revokeDevice'])
          .as('e2ee.revoke_device')
      })
      .prefix('e2ee')

    /**
     * The signed-in side of anonymous chat. Mailboxes, boards and vaults are
     * at /m/*, outside the router (see AnonymousGatewayMiddleware).
     */
    router
      .group(() => {
        router.get('pass-key', [controllers.FrontDoor, 'passKey']).as('door.pass_key')
        router.post('passes', [controllers.FrontDoor, 'passes']).as('door.passes').use(passThrottle)
        router.get('card', [controllers.FrontDoor, 'card']).as('door.card')
        router.post('cards/off', [controllers.FrontDoor, 'turnOffCards']).as('door.cards_off')
        router.post('proof', [controllers.FrontDoor, 'proof']).as('door.proof')
        router.get('invitations', [controllers.FrontDoor, 'invitations']).as('door.invitations')
        router.post('invitations/ack', [controllers.FrontDoor, 'ack']).as('door.ack')
      })
      .prefix('door')

    // The iOS app's notifications (see PushService).
    router.post('push/registration', [controllers.PushRegistrations, 'store']).as('push.store')
    router
      .delete('push/registration', [controllers.PushRegistrations, 'destroy'])
      .as('push.destroy')

    /**
     * Auth-only: with auth disabled there is just the default user, so no
     * account setup, security settings or logout.
     */
    router
      .group(() => {
        // Optional 2FA step after signing up. (The password is created when
        // turning on encryption, where it also unlocks the keys.)
        router.get('account/setup', [controllers.AccountSetup, 'create']).as('account_setup.create')

        // Settings → Security.
        router.get('settings/security', [controllers.Security, 'show']).as('security.show')

        // Settings → Appearance: theme and text size, both kept on the device.
        router.get('settings/appearance', [controllers.Appearance, 'show']).as('appearance.show')

        // Settings → Messages. Most of it is kept in the encrypted vault; who
        // can send requests is here, so turned-away requests don't notify.
        router.get('settings/messages', [controllers.Messages, 'show']).as('messages.show')
        router
          .post('settings/messages/requests', [controllers.Messages, 'updateRequests'])
          .as('messages.update_requests')
        // An optional username people can start a chat with. Never a way to
        // sign in: nothing on the sign-in or sign-up routes reads it.
        router
          .post('settings/messages/username', [controllers.Messages, 'updateUsername'])
          .as('messages.update_username')
          .use(usernameThrottle)
        router
          .post('settings/messages/username/remove', [controllers.Messages, 'removeUsername'])
          .as('messages.remove_username')

        // Settings → Security → Delete account. The browser leaves its chats first.
        router.get('settings/account/delete', [controllers.Account, 'show']).as('account.delete')
        router.delete('settings/account', [controllers.Account, 'destroy']).as('account.destroy')

        // "Confirm it's you", required before any security change below.
        router
          .get('settings/security/confirm', [controllers.Security, 'confirm'])
          .as('security.confirm')
        router
          .post('settings/security/confirm', [controllers.Security, 'storeConfirm'])
          .as('security.store_confirm')
          .use(confirmThrottle)
        router
          .post('settings/security/confirm/link', [controllers.Security, 'sendConfirmLink'])
          .as('security.send_confirm_link')
          .use([magicLinkThrottle, magicLinkIpThrottle])
        router
          .get('settings/security/confirm/link', [controllers.Security, 'confirmLinkSent'])
          .as('security.confirm_link_sent')
        // Phone-only accounts confirm with a texted code instead of a link.
        router
          .post('settings/security/confirm/text', [controllers.Security, 'sendConfirmText'])
          .as('security.send_confirm_text')
          .use(phoneCodeThrottle)

        // The link that adds an email (SignInEmailService). Asking for it is a
        // security change below; opening it may come later than that window
        // allows, and the link only works for the account that asked.
        router
          .get('settings/sign-in-email/confirm/:token', [controllers.SignInEmail, 'showConfirm'])
          .as('sign_in_email.show_confirm')
        router
          .post('settings/sign-in-email/confirm/:token', [controllers.SignInEmail, 'confirm'])
          .as('sign_in_email.confirm')

        /**
         * Security changes: only within a few minutes of signing in or
         * confirming, so a borrowed or stolen session alone can't make them.
         */
        router
          .group(() => {
            // Settings → Email (verified by an emailed link). Like a phone
            // number, an email signs in to the account, so a borrowed session
            // mustn't be able to add its own.
            router
              .get('settings/sign-in-email', [controllers.SignInEmail, 'show'])
              .as('sign_in_email.show')
            router
              .post('settings/sign-in-email', [controllers.SignInEmail, 'sendLink'])
              .as('sign_in_email.send_link')
              .use([addContactThrottle, magicLinkThrottle, magicLinkIpThrottle])
            router
              .post('settings/sign-in-email/cancel', [controllers.SignInEmail, 'cancel'])
              .as('sign_in_email.cancel')

            // Settings → Phone number (verified by a texted code). A number
            // signs in to the account (PhoneLoginService), so it's a security
            // change like the password: otherwise a borrowed session could
            // add its own number and keep getting back in.
            // Removing works even while texting is off; the rest needs a code.
            router
              .get('settings/phone', [controllers.Phone, 'show'])
              .as('phone.show')
              .use(middleware.smsEnabled())
            router
              .post('settings/phone', [controllers.Phone, 'sendCode'])
              .as('phone.send_code')
              .use([middleware.smsEnabled(), addContactThrottle, phoneCodeThrottle])
            router
              .post('settings/phone/verify', [controllers.Phone, 'verify'])
              .as('phone.verify')
              .use([middleware.smsEnabled(), phoneVerifyThrottle])
            router
              .post('settings/phone/cancel', [controllers.Phone, 'cancel'])
              .as('phone.cancel')
              .use(middleware.smsEnabled())
            router.post('settings/phone/remove', [controllers.Phone, 'destroy']).as('phone.destroy')

            router
              .post('settings/security/password', [controllers.Security, 'updatePassword'])
              .as('security.update_password')
            router
              .get('settings/security/two-factor', [controllers.Security, 'setupTwoFactor'])
              .as('security.setup_two_factor')
            router
              .post('settings/security/two-factor', [controllers.Security, 'enableTwoFactor'])
              .as('security.enable_two_factor')
            router
              .post('settings/security/two-factor/disable', [
                controllers.Security,
                'disableTwoFactor',
              ])
              .as('security.disable_two_factor')
              .use(twoFactorThrottle)
            router
              .post('settings/security/two-factor/recovery-codes', [
                controllers.Security,
                'regenerateRecoveryCodes',
              ])
              .as('security.regenerate_recovery_codes')
              .use(twoFactorThrottle)
            router
              .get('settings/security/recovery-key', [controllers.Security, 'recoveryKey'])
              .as('security.recovery_key')

            // Text message codes (2FA by SMS).
            // Turning it off works while texting is off (with an app or
            // recovery code); everything that texts doesn't.
            router
              .get('settings/security/two-factor/sms', [controllers.TwoFactorSms, 'show'])
              .as('two_factor_sms.show')
              .use(middleware.smsEnabled())
            router
              .post('settings/security/two-factor/sms', [controllers.TwoFactorSms, 'sendCode'])
              .as('two_factor_sms.send_code')
              .use([middleware.smsEnabled(), addContactThrottle, phoneCodeThrottle])
            router
              .post('settings/security/two-factor/sms/verify', [controllers.TwoFactorSms, 'verify'])
              .as('two_factor_sms.verify')
              .use([middleware.smsEnabled(), phoneVerifyThrottle])
            router
              .post('settings/security/two-factor/sms/cancel', [controllers.TwoFactorSms, 'cancel'])
              .as('two_factor_sms.cancel')
              .use(middleware.smsEnabled())
            router
              .post('settings/security/two-factor/sms/code', [
                controllers.TwoFactorSms,
                'sendDisableCode',
              ])
              .as('two_factor_sms.send_disable_code')
              .use(middleware.smsEnabled())
            router
              .post('settings/security/two-factor/sms/disable', [
                controllers.TwoFactorSms,
                'disable',
              ])
              .as('two_factor_sms.disable')
              .use(twoFactorThrottle)
          })
          .use(middleware.recentlyConfirmed())

        router.post('logout', [controllers.Session, 'destroy'])
      })
      .use(middleware.authEnabled())
  })
  .use(middleware.auth())

/**
 * Server-sent events (Transmit). Only signed-in users may connect or
 * subscribe; start/transmit.ts limits each user to their own channel.
 */
transmit.registerRoutes((route) => {
  route.middleware(middleware.auth())
})
