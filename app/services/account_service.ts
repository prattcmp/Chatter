import db from '@adonisjs/lucid/services/db'
import type User from '#models/user'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'
import UsernameService from '#services/username_service'

/**
 * Deleting an account. Its sign-in methods, devices, encryption keys, push
 * registrations and front door go with the user row (their foreign keys
 * cascade), and every session ends because its user is gone. Sign-in links
 * are kept by address, so those go by hand. A username is kept from
 * everyone for a while (UsernameService), so nobody else gets messages
 * meant for this account.
 *
 * Nothing here touches chats: the server never knew which were whose. The
 * browser leaves them, hands over the groups it owns and deletes its vault
 * first (ChatClient.leaveEverything).
 */
/** Mail messages deleted per step (their attachments go with them). */
const MAIL_BATCH = 200

export default class AccountService {
  static async delete(user: User) {
    await this.deleteMail(user.id)
    await db.transaction(async (trx) => {
      if (user.email) await trx.from('auth_tokens').where('email', user.email).delete()
      await UsernameService.holdForDeletedAccount(trx, user)
      await trx.from('users').where('id', user.id).delete()
    })
    // Their Proton accounts go from Proton Mail Bridge too. It takes its time.
    void ProtonMail.tidy()
  }

  /**
   * The mail the server kept for them, a little at a time. Left to the
   * user row's cascade, hundreds of MB of messages and attachments went in
   * one transaction that outlasted the browser's wait (December 2026).
   * Safe to stop partway: deleting again picks up where this left off.
   */
  private static async deleteMail(userId: number) {
    for (;;) {
      const rows = await db
        .from('mail_messages')
        .where('user_id', userId)
        .limit(MAIL_BATCH)
        .select('id')
      if (!rows.length) return
      const ids = rows.map((row: { id: number }) => row.id)
      await db.from('mail_messages').whereIn('id', ids).delete()
    }
  }
}
