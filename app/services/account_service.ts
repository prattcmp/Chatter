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
export default class AccountService {
  static async delete(user: User) {
    await db.transaction(async (trx) => {
      if (user.email) await trx.from('auth_tokens').where('email', user.email).delete()
      await UsernameService.holdForDeletedAccount(trx, user)
      await trx.from('users').where('id', user.id).delete()
    })
    // Their Proton accounts go from Proton Mail Bridge too. It takes its time.
    void ProtonMail.tidy()
  }
}
