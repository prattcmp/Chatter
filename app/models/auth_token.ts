import { AuthTokenSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'

export type AuthTokenPurpose = 'signup' | 'login'

/**
 * A single-use magic link. See MagicLinkService.
 */
export default class AuthToken extends AuthTokenSchema {
  // Narrow the generated string column to the purposes we issue.
  declare purpose: AuthTokenPurpose

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
