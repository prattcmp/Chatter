import logger from '@adonisjs/core/services/logger'
import MailAccount from '#models/mail/mail_account'
import { imapClient } from '#services/mail/imap_connection'
import { NotConnectedError } from '#services/mail/mail_oauth_service'
import MailSealing, { NOT_CHOSEN } from '#services/mail/mail_sealing'
import { mailServerProblem } from '#services/mail/plain_errors'
import { NOT_ACCEPTED, gmailAccess, isGmailServer, notGmail } from '#shared/mail/gmail'

/** Why Gmail couldn't be connected, in words for the person connecting it. */
export class GmailSignInError extends Error {}

/**
 * Gmail with an app password (shared/mail/gmail.ts), for when signing in
 * with Google doesn't work. The servers are Google's, never typed, so all
 * that's asked for is the address and the app password. The account is a
 * plain IMAP one at those servers.
 */
export default class GmailMailService {
  /** Checks the app password at Google, then makes (or updates) the account. */
  static async signIn(userId: number, email: string, typed: string, alwaysOn: boolean) {
    const wrong = notGmail(email)
    if (wrong) throw new GmailSignInError(wrong)
    const { incoming, outgoing, login } = gmailAccess(email, typed)
    await this.check(email, login.password)

    const account = (await this.existing(userId, email)) ?? new MailAccount()
    const isNew = !account.$isPersisted
    if (isNew && MailSealing.mustChoose(alwaysOn)) throw new NotConnectedError(NOT_CHOSEN.error)
    // From Google's sign-in, it's the same servers and mailbox, so what's synced stays.
    account.merge({
      userId,
      provider: 'imap',
      emailAddress: email,
      imapHost: incoming.host,
      imapPort: incoming.port,
      imapSecure: incoming.secure,
      imapUsername: email,
      imapPassword: login.password,
      smtpHost: outgoing.host,
      smtpPort: outgoing.port,
      smtpSecure: outgoing.secure,
      smtpUsername: email,
      smtpPassword: login.password,
      oauthRefreshToken: null,
      oauthAccessToken: null,
      oauthExpiresAt: null,
      lastSyncError: null,
    })
    if (isNew) {
      const others = await MailAccount.query().where('userId', userId).first()
      account.isDefault = !others
    }
    await account.save()
    return account
  }

  /** The same mailbox, already here: added by hand at Gmail's servers, or by Google's sign-in. */
  static async existing(userId: number, email: string) {
    const candidates = await MailAccount.query()
      .where('userId', userId)
      .where('emailAddress', email)
      .whereIn('provider', ['imap', 'google'])
    return (
      candidates.find((account) => account.provider === 'google') ??
      candidates.find((account) => isGmailServer(account.imapHost))
    )
  }

  private static async check(email: string, password: string) {
    const { incoming } = gmailAccess(email, password)
    const probe = new MailAccount()
    probe.merge({
      provider: 'imap',
      emailAddress: email,
      imapHost: incoming.host,
      imapPort: incoming.port,
      imapSecure: incoming.secure,
      imapUsername: email,
      imapPassword: password,
    })
    const client = await imapClient(probe)
    try {
      await client.connect()
      await client.logout()
    } catch (error) {
      client.close()
      logger.info({ err: error }, 'Gmail sign-in with an app password failed')
      if ((error as { authenticationFailed?: boolean }).authenticationFailed) {
        throw new GmailSignInError(NOT_ACCEPTED)
      }
      throw new GmailSignInError(
        `Couldn’t check that with Gmail: ${mailServerProblem(error, 'incoming', probe)}`
      )
    }
  }
}
