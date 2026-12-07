import { DateTime } from 'luxon'
import { transact } from '#services/database'
import { Exception } from '@adonisjs/core/exceptions'
import type { AllyUserContract } from '@adonisjs/ally/types'
import User from '#models/user'
import SocialAccount from '#models/social_account'
import DefaultUserService from '#services/default_user_service'
import type { SocialProvider } from '#config/chatter'
import type { PendingSocialLink } from '#services/magic_link_service'

export const PROVIDER_LABELS: Record<SocialProvider, string> = {
  google: 'Google',
  microsoft: 'Microsoft',
  facebook: 'Facebook',
}

/**
 * The user-facing message when a provider's redirect came back without a
 * usable sign-in, or null if it can go ahead. Never uses the provider's own
 * error text: it's in the URL, so anyone could write it.
 */
export function oauthFailure(
  driver: { accessDenied(): boolean; stateMisMatch(): boolean; hasError(): boolean },
  provider: SocialProvider
): string | null {
  const label = PROVIDER_LABELS[provider]
  if (driver.accessDenied()) return `${label} sign-in was canceled.`
  if (driver.stateMisMatch()) return `${label} sign-in expired. Please try again.`
  if (driver.hasError()) return `${label} sign-in failed. Please try again.`
  return null
}

/**
 * A sign-in we refuse on purpose; the message is safe to show the user.
 */
export class SocialLoginRefused extends Exception {}

/**
 * The provider doesn't vouch for the email (Facebook, Microsoft), so the
 * email's owner has to confirm it before this identity creates or links an
 * account. Otherwise someone could register the provider with another
 * person's email and pre-claim (or take over) their account.
 */
export class SocialEmailUnconfirmed extends Exception {
  constructor(
    readonly email: string,
    readonly link: PendingSocialLink
  ) {
    super('The email must be confirmed before this sign-in can continue.')
  }
}

export default class SocialAuthService {
  /**
   * Maps a provider identity to a local user:
   *
   * 1. Already linked → that user.
   * 2. Provider didn't verify the email → nothing yet: throws
   *    SocialEmailUnconfirmed, and the caller emails a link that links the
   *    identity once the email's owner uses it.
   * 3. Verified email matching an existing user → link.
   * 4. Otherwise → new user (verified email).
   *
   * New users are created without a name: they confirm it on /start, where
   * `suggestedName` (the provider's name) prefills the field.
   */
  static async resolveUser(
    provider: SocialProvider,
    allyUser: AllyUserContract<any>
  ): Promise<{ user: User; suggestedName: string | null }> {
    const providerUserId = String(allyUser.id)
    const suggestedName = allyUser.name || null
    const verified = allyUser.emailVerificationState === 'verified'

    const linked = await SocialAccount.query()
      .where({ provider, providerUserId })
      .preload('user')
      .first()
    if (linked) {
      return { user: linked.user, suggestedName }
    }

    // Without an email there's no way to match or contact the user. The
    // default account isn't usable while auth is enabled.
    const email = allyUser.email?.trim().toLowerCase()
    if (!email || email === DefaultUserService.email()) {
      throw new SocialLoginRefused(
        `${PROVIDER_LABELS[provider]} didn't share an email address. Sign in with your email instead.`
      )
    }

    if (!verified) {
      throw new SocialEmailUnconfirmed(email, { provider, providerUserId, suggestedName })
    }

    // One transaction, so a failed link never leaves a half-created user behind.
    return transact(async (trx) => {
      let user = await User.query({ client: trx }).where('email', email).first()

      if (!user) {
        // No name yet: it's confirmed on /start (prefilled with suggestedName).
        user = await User.create({ email, emailVerifiedAt: DateTime.now() }, { client: trx })
      } else if (!user.emailVerifiedAt) {
        // A verified provider email also verifies the existing account.
        user.emailVerifiedAt = DateTime.now()
        await user.useTransaction(trx).save()
      }

      await SocialAccount.create({ userId: user.id, provider, providerUserId }, { client: trx })
      return { user, suggestedName }
    })
  }
}
