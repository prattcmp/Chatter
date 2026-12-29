import type { AuthTokenPurpose } from '#models/auth_token'
import string from '@adonisjs/core/helpers/string'
import ChatterMail from '#mails/chatter_mail'

export default class MagicLinkNotification extends ChatterMail {
  subject: string

  constructor(
    readonly email: string,
    readonly url: string,
    readonly purpose: AuthTokenPurpose,
    readonly expiresIn: string
  ) {
    super()
    this.subject =
      purpose === 'signup'
        ? 'Confirm your email'
        : purpose === 'add_email'
          ? 'Confirm your new email'
          : 'Your sign-in link'
  }

  prepare() {
    this.message.to(this.email)
    this.view('magic_link', {
      url: this.url,
      email: this.email,
      purpose: this.purpose,
      // '15m' -> '15 minutes'
      expiresIn: string.milliseconds.format(string.milliseconds.parse(this.expiresIn), true),
    })
  }
}
