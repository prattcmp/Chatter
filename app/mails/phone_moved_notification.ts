import ChatterMail from '#mails/chatter_mail'

/**
 * Tells an account that its phone number was proven by someone else and
 * moved to their account (see PhoneService.assign). Numbers get reassigned,
 * so this is often expected, but if it isn't, its owner should know.
 */
export default class PhoneMovedNotification extends ChatterMail {
  subject = 'Your phone number was moved to another account'

  constructor(
    readonly email: string,
    readonly ending: string
  ) {
    super()
  }

  prepare() {
    this.message.to(this.email)
    this.view('phone_moved', { email: this.email, ending: this.ending })
  }
}
