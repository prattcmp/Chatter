import ChatterMail from '#mails/chatter_mail'

/**
 * Tells the old address that the account's email was changed (see
 * EmailService.confirm). Expected when the owner did it; if not, they
 * should know their account is in someone else's hands.
 */
export default class EmailChangedNotification extends ChatterMail {
  subject = 'Your sign-in email was changed'

  constructor(
    readonly email: string,
    readonly newEmail: string
  ) {
    super()
  }

  prepare() {
    this.message.to(this.email)
    this.view('email_changed', { email: this.email, newEmail: this.newEmail })
  }
}
