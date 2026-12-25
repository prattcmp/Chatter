/**
 * Signing in to Proton, one step at a time, so a page can ask for what the
 * account needs: the password, then (if Proton asks) its human check, then
 * a 2FA code, then (in two-password mode) the mailbox password. Ends with
 * the session and the key passphrase, which is what the bridge keeps
 * instead of any password.
 */
import {
  ProtonApiError,
  ProtonClient,
  humanVerificationUrl,
  type ClientOptions,
  type HumanVerification,
} from './api.js'
import { KeyUnlockError, unlockUserKeys, userKeyPass } from './crypto.js'

export type LoginStep = 'human-verification' | 'totp' | 'mailbox-password' | 'done'

const TOTP = 1
const FIDO2 = 2
const TWO_PASSWORD_MODE = 2

export type LoginResult = {
  client: ProtonClient
  keyPass: string
  userId: string
  email: string
  displayName: string
}

export class ProtonLogin {
  readonly client: ProtonClient
  private password = ''
  private twoPasswordMode = false
  private username = ''
  private verificationToken = ''
  step: LoginStep = 'done'
  result: LoginResult | null = null
  /** At the 'human-verification' step: Proton's page for its check, to open in a browser. */
  verifyUrl: string | null = null

  constructor(options: Omit<ClientOptions, 'onAuth'> = {}) {
    this.client = new ProtonClient(null, options)
  }

  /** The first step: username and password (SRP). Returns what comes next. */
  async start(username: string, password: string): Promise<LoginStep> {
    this.username = username.trim()
    this.password = password
    return this.signIn()
  }

  /** After Proton's check is done in the browser: the same sign-in, with its token. */
  async humanVerified(): Promise<LoginStep> {
    if (this.step !== 'human-verification') throw new Error('No check is needed now.')
    return this.signIn({ token: this.verificationToken, type: 'captcha' })
  }

  private async signIn(verification?: HumanVerification): Promise<LoginStep> {
    let auth
    try {
      auth = await this.client.login(this.username, this.password, verification)
    } catch (error) {
      const check = error instanceof ProtonApiError ? error.humanVerification : null
      if (!check) {
        this.password = ''
        throw error
      }
      if (!check.methods.includes('captcha')) {
        this.password = ''
        throw new Error(
          'Proton wants to check this sign-in by email or text message, which Chatter can’t do yet. Try again later or from another network.'
        )
      }
      // Asked again (the check wasn't finished, or Proton wants a new one):
      // the same step, with the page for the newest token.
      this.verificationToken = check.token
      this.verifyUrl = humanVerificationUrl(check.token)
      return (this.step = 'human-verification')
    }
    this.verificationToken = ''
    this.verifyUrl = null
    this.twoPasswordMode = auth.PasswordMode === TWO_PASSWORD_MODE
    const twoFactor = auth['2FA']?.Enabled ?? 0
    if (twoFactor & TOTP) return (this.step = 'totp')
    if (twoFactor & FIDO2) {
      await this.client.logout().catch(() => undefined)
      throw new Error(
        'This account only has a security key for two-factor sign-in. Add an authenticator app at proton.me to sign in here.'
      )
    }
    return this.afterSecondFactor()
  }

  async totp(code: string): Promise<LoginStep> {
    if (this.step !== 'totp') throw new Error('No code is needed now.')
    try {
      await this.client.submitTotp(code.replace(/\s+/g, ''))
    } catch (error) {
      if (error instanceof ProtonApiError)
        throw new Error('That code didn’t work. Try the next one.')
      throw error
    }
    return this.afterSecondFactor()
  }

  private async afterSecondFactor(): Promise<LoginStep> {
    if (this.twoPasswordMode) return (this.step = 'mailbox-password')
    await this.unlock(this.password)
    return (this.step = 'done')
  }

  async mailboxPassword(password: string): Promise<LoginStep> {
    if (this.step !== 'mailbox-password') throw new Error('No mailbox password is needed now.')
    await this.unlock(password)
    return (this.step = 'done')
  }

  private async unlock(password: string) {
    const [user, salts] = await Promise.all([this.client.user(), this.client.salts()])
    const keyPass = userKeyPass(password, user.Keys, salts)
    try {
      await unlockUserKeys(user.Keys, keyPass)
    } catch (error) {
      if (error instanceof KeyUnlockError && !this.twoPasswordMode) {
        throw new KeyUnlockError('The account’s keys did not unlock with this password.')
      }
      throw error
    }
    this.password = ''
    this.result = {
      client: this.client,
      keyPass,
      userId: user.ID,
      email: user.Email,
      displayName: user.DisplayName || user.Name,
    }
  }

  /** Gives up: ends the half-made session at Proton. */
  async cancel() {
    this.password = ''
    if (!this.result) await this.client.logout().catch(() => undefined)
  }
}
