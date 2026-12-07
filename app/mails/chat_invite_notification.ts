import ChatterMail from '#mails/chatter_mail'

/**
 * "<Full Name> is trying to chat with you", sent to an invitee who has no
 * account (rate-limited per address, see InviteMailService). It never
 * contains the sender's email or any message content (which the server
 * can't read anyway). `stopUrl` silences these emails; it's also offered as
 * a one-click unsubscribe (RFC 8058) so mail apps can show their own button.
 */
export default class ChatInviteNotification extends ChatterMail {
  subject: string

  constructor(
    readonly email: string,
    readonly senderName: string,
    readonly url: string,
    readonly optOut: { stopUrl: string; oneClickUrl: string }
  ) {
    super()
    this.subject = `${senderName} is trying to chat with you`
  }

  prepare() {
    this.message
      .to(this.email)
      .header('List-Unsubscribe', `<${this.optOut.oneClickUrl}>`)
      .header('List-Unsubscribe-Post', 'List-Unsubscribe=One-Click')
    this.view('chat_invite', {
      url: this.url,
      email: this.email,
      senderName: this.senderName,
      stopUrl: this.optOut.stopUrl,
    })
  }
}
