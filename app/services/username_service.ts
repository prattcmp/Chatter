import { DateTime } from 'luxon'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type User from '#models/user'
import { sqlTime, transact } from '#services/database'
import { normalizeUsername, usernameProblem } from '#shared/username'

/**
 * How long a username someone let go stays out of anyone else's hands.
 * Other people's apps keep looking an address up for 30 days after writing
 * to it (shared/chat/client.ts, RECHECKS), and invitations last as long, so
 * nothing sent to the old owner reaches a new one.
 */
export const HOLD_DAYS = 30
/**
 * Names one account can hold at once. Without a limit, someone could keep
 * changing names to keep many of them away from everyone else.
 */
export const MAX_HOLDS = 3

export type ClaimOutcome = { ok: true; username: string } | { ok: false; error: string }

const TAKEN = 'That username is taken.'

/** A unique index refused the row: someone else took the name first. */
const isDuplicate = (error: unknown) => {
  const code = (error as { code?: string }).code ?? ''
  return code === 'ER_DUP_ENTRY' || code.startsWith('SQLITE_CONSTRAINT')
}

/**
 * Optional usernames: the one way to reach someone that the account itself
 * picks (see shared/username.ts). Each is unique, so a chat started with
 * `@name` reaches exactly one account. Nothing here signs anyone in, and
 * nothing at sign-in or sign-up reads them.
 *
 * Saying a name is taken does tell a signed-in person that someone has it.
 * That can't be helped if names are to be unique; the lookups chats use
 * still never say (FrontDoorService).
 */
export default class UsernameService {
  /** Sets or changes `user`'s username. Their old one, if any, is held for them. */
  static async claim(user: User, typed: string): Promise<ClaimOutcome> {
    const name = normalizeUsername(typed)
    if (!name) return { ok: false, error: usernameProblem(typed)! }
    if (name === user.username) return { ok: true, username: name }

    try {
      const outcome = await transact(async (trx) => {
        const now = DateTime.now()
        await this.pruneHolds(trx, now)
        const hold = await trx.from('username_holds').where('username', name).first()
        if (hold && hold.user_id !== user.id) return TAKEN
        const owner = await trx
          .from('users')
          .where('username', name)
          .whereNot('id', user.id)
          .first()
        if (owner) return TAKEN

        if (hold) {
          // Their own, from before: taking it back ends the hold.
          await trx.from('username_holds').where('username', name).delete()
        } else {
          const [{ count }] = await trx
            .from('username_holds')
            .where('user_id', user.id)
            .count('* as count')
          if (Number(count) >= MAX_HOLDS) {
            return "You've changed your username several times lately. Try again in a few weeks."
          }
        }

        const current = await trx.from('users').where('id', user.id).select('username').first()
        if (current?.username) await this.hold(trx, current.username, user.id, now)
        await trx.from('users').where('id', user.id).update({ username: name })
        return null
      })
      if (outcome) return { ok: false, error: outcome }
    } catch (error) {
      if (isDuplicate(error)) return { ok: false, error: TAKEN }
      throw error
    }
    user.username = name
    return { ok: true, username: name }
  }

  /** Removes `user`'s username. It's held for them for a while, in case they want it back. */
  static async remove(user: User) {
    await transact(async (trx) => {
      const current = await trx.from('users').where('id', user.id).select('username').first()
      if (!current?.username) return
      await this.hold(trx, current.username, user.id, DateTime.now())
      await trx.from('users').where('id', user.id).update({ username: null })
    })
    user.username = null
  }

  /**
   * For AccountService, in its transaction: a deleted account's username is
   * held for nobody, so for a while nobody can take it.
   */
  static async holdForDeletedAccount(trx: TransactionClientContract, user: User) {
    if (user.username) await this.hold(trx, user.username, null, DateTime.now())
  }

  private static async hold(
    trx: TransactionClientContract,
    username: string,
    userId: number | null,
    now: DateTime
  ) {
    await trx.from('username_holds').where('username', username).delete()
    await trx.table('username_holds').insert({
      username,
      user_id: userId,
      released_until: sqlTime(now.plus({ days: HOLD_DAYS })),
    })
  }

  /** Holds that ran out are forgotten, along with whose they were. */
  private static async pruneHolds(trx: TransactionClientContract, now: DateTime) {
    await trx.from('username_holds').where('released_until', '<=', sqlTime(now)).delete()
  }
}
