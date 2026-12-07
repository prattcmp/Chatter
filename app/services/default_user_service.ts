import config from '@adonisjs/core/services/config'
import User from '#models/user'

/**
 * Everything about the single default user that the app runs as
 * when auth is disabled (`chatter.auth.enabled = false`).
 */
export default class DefaultUserService {
  static isActive() {
    return !config.get<boolean>('chatter.auth.enabled')
  }

  static email() {
    return config.get<string>('chatter.auth.defaultUserEmail')
  }

  /** Whether `user` is the default account (as opposed to a real one). */
  static isDefault(user: User) {
    return user.email === this.email()
  }

  /**
   * Whether `user` may be signed in under the current mode: only the default
   * account when auth is disabled, only real accounts when it's enabled.
   * This keeps the two modes' data apart when AUTH_ENABLED is switched.
   */
  static belongsToMode(user: User) {
    return this.isActive() === this.isDefault(user)
  }

  static find() {
    return User.findBy('email', this.email())
  }

  /**
   * Creates the default user. It has no password, so it can never be
   * signed in to with credentials. firstOrCreate on the unique email
   * keeps double submits harmless.
   */
  static create(fullName: string) {
    return User.firstOrCreate({ email: this.email() }, { fullName })
  }
}
