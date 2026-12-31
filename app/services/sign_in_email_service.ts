import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import mail from '@adonisjs/mail/services/main'
import type { Session } from '@adonisjs/session'
import EmailChangedNotification from '#mails/email_changed_notification'
import type AuthToken from '#models/auth_token'
import type User from '#models/user'
import { afterResponse } from '#services/after_response'
import ContactTakenService, { addLimits } from '#services/contact_taken_service'
import DefaultUserService from '#services/default_user_service'
import { takeAll } from '#services/limits'
import MagicLinkService from '#services/magic_link_service'
import { networkOf } from '#services/network'

/** Session key for the email waiting for its link to be opened. */
const PENDING_KEY = 'sign_in_email.pending'

export type ConfirmOutcome = 'added' | 'taken'

/**
 * Adding or changing the email you sign in with, from Settings. An email
 * counts only once a link sent to it is opened: whoever has it can then sign
 * in by emailed link and receives chats addressed to it.
 *
 * The link is bound to the account that asked for it, and only works while
 * signed in to that account. Otherwise someone could add a victim's email to
 * their own account and talk the victim into opening the link, after which
 * the victim's emailed sign-in links would quietly open the other account.
 *
 * An email that already signs in to another account is never moved: it's
 * that account's main way in. Its inbox gets a notice instead of a link
 * (ContactTakenService), and whoever asked sees what they'd see for any
 * email, so nobody else can ask who has an account.
 */
export default class SignInEmailService {
  /** The email waiting for its link, if any. */
  static pending(session: Session): string | null {
    const value: unknown = session.get(PENDING_KEY)
    return typeof value === 'string' ? value : null
  }

  static cancel(session: Session) {
    session.forget(PENDING_KEY)
  }

  /**
   * Emails a link that adds `email` to `user`, or a notice if another account
   * has it. Which of the two is found out only once the request is answered.
   * Inside the per-email cooldown nothing is sent and the earlier link keeps
   * working. 'too_many' says the same for every email.
   */
  static async sendLink(ctx: HttpContext, user: User, email: string): Promise<'sent' | 'too_many'> {
    if (await MagicLinkService.startCooldown(email, 'add_email')) {
      if (!(await takeAll(addLimits(email, networkOf(ctx.request.ip()))))) {
        await MagicLinkService.clearCooldown(email, 'add_email')
        return 'too_many'
      }
      afterResponse(ctx, 'add_email', async () => {
        if (email === DefaultUserService.email()) return
        if (await ContactTakenService.isTaken(user, 'email', email)) {
          await ContactTakenService.tellEmail(email)
        } else {
          await MagicLinkService.issue(email, 'add_email', user)
        }
      })
    }
    ctx.session.put(PENDING_KEY, email)
    return 'sent'
  }

  /** Seconds until another link can go to the pending email. */
  static resendAvailableIn(email: string) {
    return MagicLinkService.resendAvailableIn(email, 'add_email')
  }

  /**
   * Whether `token` is an add-email link that `user` may use. Checked before
   * the link is used up, so opening it in the wrong place doesn't spend it.
   */
  static belongsTo(token: AuthToken, user: User | undefined) {
    return token.purpose === 'add_email' && Boolean(user) && token.userId === user!.id
  }

  /**
   * Adds the (now proven) email to `user`, replacing any earlier one, whose
   * inbox is told. Changes nothing when another account got it since the link was sent.
   */
  static async confirm(session: Session, user: User, email: string): Promise<ConfirmOutcome> {
    if (email === DefaultUserService.email()) return 'taken'
    if (await ContactTakenService.isTaken(user, 'email', email)) return 'taken'

    const previous = user.email
    user.email = email
    user.emailVerifiedAt = DateTime.now()
    await user.save()
    this.cancel(session)

    if (previous && previous !== email) {
      mail
        .sendLater(new EmailChangedNotification(previous, email))
        .catch((error) => logger.warn({ err: error }, 'Email change notice not sent'))
    }
    return 'added'
  }
}
