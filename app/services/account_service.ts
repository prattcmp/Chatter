import db from '@adonisjs/lucid/services/db'
import type User from '#models/user'

/**
 * Deleting an account. Its sign-in methods, devices, encryption keys, push
 * registrations and front door go with the user row (their foreign keys
 * cascade), and every session ends because its user is gone. Sign-in links
 * are kept by address, so those go by hand.
 *
 * Nothing here touches chats: the server never knew which were whose. The
 * browser leaves them, hands over the groups it owns and deletes its vault
 * first (ChatClient.leaveEverything).
 */
export default class AccountService {
  static async delete(user: User) {
    await db.transaction(async (trx) => {
      if (user.email) await trx.from('auth_tokens').where('email', user.email).delete()
      await trx.from('users').where('id', user.id).delete()
    })
  }
}
