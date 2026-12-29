import { AuthTokenSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

/**
 * 'confirm': a sign-in link sent by "confirm it's you" (see SecurityController.sendConfirmLink).
 * 'add_email': adds the email to the account that asked (see SignInEmailService); never signs in.
 */
export type AuthTokenPurpose = 'signup' | 'login' | 'confirm' | 'add_email'

/**
 * A single-use magic link. See MagicLinkService.
 */
export default class AuthToken extends AuthTokenSchema {
  // Narrow the generated string column to the purposes we issue.
  declare purpose: AuthTokenPurpose

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
