import logger from '@adonisjs/core/services/logger'
import MailAccount from '#models/mail/mail_account'
import { imapClient } from '#services/mail/imap_connection'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import { mailServerProblem } from '#services/mail/plain_errors'
import { NOT_ACCEPTED, appPassword, notYahoo } from '#shared/mail/yahoo'

/** Why Yahoo Mail couldn't be connected, in words for the person connecting it. */
export class YahooSignInError extends Error {}

/**
 * Yahoo Mail with an app password: a password Yahoo makes for one app
 * (Account security → Create app password), which its owner can delete
 * there. Yahoo's own sign-in (OAuth) reads mail only for apps Yahoo has
 * approved, so this is the way in on a server without one
 * (config/email.ts, `oauth.yahoo`).
 *
 * The servers are Yahoo's, never typed (OAUTH_PROVIDERS), so all that's
 * asked for is the address and the app password.
 */
export default class YahooMailService {
  /** Checks the app password at Yahoo, then makes (or updates) the account. */
  static async signIn(userId: number, email: string, typed: string, alwaysOn: boolean) {
    const wrong = notYahoo(email)
    if (wrong) throw new YahooSignInError(wrong)
    const password = appPassword(typed)
    await this.check(email, password)
    return MailOAuthService.keep(userId, 'yahoo', email, null, {
      imapPassword: password,
      smtpPassword: password,
      oauthRefreshToken: null,
      oauthAccessToken: null,
      oauthExpiresAt: null,
      alwaysOn,
    })
  }

  private static async check(email: string, password: string) {
    const probe = new MailAccount()
    probe.merge({ provider: 'yahoo', emailAddress: email, imapPassword: password })
    const client = await imapClient(probe)
    try {
      await client.connect()
      await client.logout()
    } catch (error) {
      client.close()
      logger.info({ err: error }, 'Yahoo sign-in failed')
      if ((error as { authenticationFailed?: boolean }).authenticationFailed) {
        throw new YahooSignInError(NOT_ACCEPTED)
      }
      const { label } = OAUTH_PROVIDERS.yahoo
      throw new YahooSignInError(
        `Couldn’t check that with ${label}: ${mailServerProblem(error, 'incoming', probe)}`
      )
    }
  }
}
