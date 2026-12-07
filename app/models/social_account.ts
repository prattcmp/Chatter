import { SocialAccountSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import User from '#models/user'
import type { SocialProvider } from '#config/chatter'

/**
 * A user's identity at a social provider. See SocialAuthService.
 */
export default class SocialAccount extends SocialAccountSchema {
  // Narrow the generated string column to the providers we support.
  declare provider: SocialProvider

  @belongsTo(() => User)
  declare user: BelongsTo<typeof User>
}
