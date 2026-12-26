import logger from '@adonisjs/core/services/logger'
import MailAccount from '#models/mail/mail_account'
import { imapClient } from '#services/mail/imap_connection'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import { mailServerProblem } from '#services/mail/plain_errors'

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
  static async signIn(userId: number, email: string, typed: string) {
    if (/@yahoo\.co\.jp$/i.test(email)) {
      throw new YahooSignInError(
        'Yahoo! JAPAN is a separate service with its own mail servers. Go back and choose “Another provider”.'
      )
    }
    // Yahoo shows it in groups of four, and copying takes the spaces along.
    const password = typed.replace(/\s+/g, '')
    await this.check(email, password)
    return MailOAuthService.keep(userId, 'yahoo', email, null, {
      imapPassword: password,
      smtpPassword: password,
      oauthRefreshToken: null,
      oauthAccessToken: null,
      oauthExpiresAt: null,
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
        throw new YahooSignInError(
          'Yahoo didn’t accept that address and app password. Your usual Yahoo password doesn’t work here: make an app password at Yahoo and paste it in.'
        )
      }
      const { label } = OAUTH_PROVIDERS.yahoo
      throw new YahooSignInError(
        `Couldn’t check that with ${label}: ${mailServerProblem(error, 'incoming', probe)}`
      )
    }
  }
}
