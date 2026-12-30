import { UserSchema } from '#database/schema'
import { beforeCreate, hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import SocialAccount from '#models/social_account'
import { passwordIdFor, type LoginPublicKey } from '#shared/e2ee/password'
import { DbRememberMeTokensProvider } from '@adonisjs/auth/session'

/**
 * Makes "stay signed in" tokens, but never takes one: the session guard would
 * replace it its own way, without telling a stolen token from a lost reply.
 * RememberedSignInService does that instead, before the guard looks.
 */
class RememberMeTokens extends DbRememberMeTokensProvider<typeof User> {
  async verify() {
    return null
  }
}

export default class User extends UserSchema {
  /** "Stay signed in" tokens, for "Keep me signed in" (see RememberedSignInService). */
  static rememberMeTokens = new RememberMeTokens({ tokenableModel: User })

  @hasMany(() => SocialAccount)
  declare socialAccounts: HasMany<typeof SocialAccount>

  /**
   * The identity the password is salted with is fixed when the account is
   * made: its email, or its number for a phone-only account. It never
   * changes afterward, even if the email or number does.
   */
  @beforeCreate()
  static assignPasswordId(user: User) {
    user.passwordId ??= passwordIdFor(user)
  }

  /** How the account is shown to its owner: the email, else the number. */
  get address(): string {
    return this.email ?? this.phone ?? ''
  }

  /**
   * Passwordless accounts (magic link or social only) have no login key.
   * The server never stores the password itself, only the public half of a
   * key pair derived from it in the browser (see PasswordAuthService).
   */
  get hasPassword() {
    return Boolean(this.loginEdPub && this.loginPqPub)
  }

  get loginPublicKey(): LoginPublicKey | null {
    return this.loginEdPub && this.loginPqPub ? { ed: this.loginEdPub, pq: this.loginPqPub } : null
  }

  /**
   * Whether any two-factor authentication is on: an authenticator app,
   * text messages, or both (see TwoFactorService).
   */
  get hasTwoFactor() {
    return this.hasAuthenticator || this.hasSmsTwoFactor
  }

  get hasAuthenticator() {
    return Boolean(this.twoFactorEnabledAt)
  }

  get hasSmsTwoFactor() {
    return Boolean(this.twoFactorPhone)
  }

  get initials() {
    if (!this.fullName && !this.email) return this.phone ? this.phone.slice(-2) : '?'
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email!.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }

    return `${first.slice(0, 2)}`.toUpperCase()
  }
}
