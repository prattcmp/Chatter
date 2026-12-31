import ChatterMail from '#mails/chatter_mail'

/**
 * Tells an email that signs in to an account that someone entered it on
 * another one (see ContactTakenService). It goes instead of the link that
 * would add it.
 */
export default class ContactTakenNotification extends ChatterMail {
  subject = 'An attempt was made to add your email to another account'

  constructor(
    readonly email: string,
    readonly notice: string[]
  ) {
    super()
  }

  prepare() {
    this.message.to(this.email)
    this.view('contact_taken', { email: this.email, notice: this.notice })
  }
}
