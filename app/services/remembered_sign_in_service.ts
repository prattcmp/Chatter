import { createHash, createHmac } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { Secret, safeEqual } from '@adonisjs/core/helpers'
import { RememberMeToken } from '@adonisjs/auth/session'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import env from '#start/env'
import { REMEMBER_FOR } from '#config/auth'
import { transact } from '#services/database'

const TABLE = 'remember_me_tokens'

/** Session key: the family of this session's token, which ends it when revoked. */
export const FAMILY_KEY = 'auth.remember_family'

/**
 * Session key: the token this session's one took over from, until a request
 * of this session shows that the device got both (see `isCurrent`).
 */
export const REPLACED_TOKEN_KEY = 'auth.remember_replaced'

/**
 * How long a replaced token is still taken from requests that were on their
 * way when the device got the new one. As long as a request may take
 * (REQUEST_TIMEOUT_MS in frontend/lib/http.ts).
 */
const LEEWAY_MS = 30_000

type Time = Date | number | string
type Row = {
  id: number
  tokenable_id: number
  hash: string
  family: number | null
  replaces: number | null
  expires_at: Time
  replaced_at: Time | null
  revoked_at: Time | null
}

const msOf = (time: Time) => new Date(time).getTime()
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const familyOf = (row: Row) => row.family ?? row.id

type Exchange =
  | { outcome: 'restored'; userId: number; family: number; replaced: number; value: string }
  | { outcome: 'reused'; userId: number }
  | { outcome: 'refused' }

/**
 * "Keep me signed in": brings a lapsed session back with the device's token,
 * and replaces the token each time. The way OAuth servers rotate refresh
 * tokens (RFC 9700, section 4.14.2):
 *
 * - Every use replaces the token, so a copied one doesn't last.
 * - A replaced token that's used again means two devices have it, and we
 *   can't tell which is the thief: the whole family is revoked, with the
 *   sessions it brought back, and both have to sign in.
 * - Only what can't be a copy is let through. A reply can get lost, or be one
 *   that can't bring cookies (the apps' realtime connection), so a token
 *   counts as replaced once the new one, or its session, is used: until then
 *   nobody has it. And several requests can be on their way at once, so a
 *   replaced token is taken for LEEWAY_MS more. Both get the same new token.
 *
 * The auth package's own way deletes a token as soon as it's used, whether or
 * not the device ever hears of the next. That signed devices out at random,
 * and told a stolen token from a lost reply no better. It's switched off:
 * see RememberMeTokens in models/user.ts.
 */
export default class RememberedSignInService {
  /**
   * Signs the request in with its token if its session has lapsed. Runs
   * before the session guard, which then finds a session like any other.
   */
  static async restore(ctx: HttpContext) {
    const guard = ctx.auth.use('web')
    if (ctx.session.has(guard.sessionKeyName)) return null
    const held = RememberMeToken.decode(ctx.request.encryptedCookie(guard.rememberMeKeyName))
    if (!held) return null

    const exchange = await transact((trx) => this.#exchange(trx, held))
    if (exchange.outcome === 'reused') {
      logger.warn(
        { user_id: exchange.userId },
        'A replaced "stay signed in" token was used again: signed out that device and any copy'
      )
      ctx.response.clearCookie(guard.rememberMeKeyName)
    }
    if (exchange.outcome !== 'restored') return null
    const user = await User.find(exchange.userId)
    if (!user) return null

    ctx.response.encryptedCookie(guard.rememberMeKeyName, exchange.value, {
      maxAge: REMEMBER_FOR,
      httpOnly: true,
    })
    ctx.session.put(guard.sessionKeyName, user.id)
    ctx.session.put(FAMILY_KEY, exchange.family)
    ctx.session.put(REPLACED_TOKEN_KEY, exchange.replaced)
    ctx.session.regenerate()
    return user
  }

  /**
   * Whether a live session may go on: not once its token's family was
   * revoked. The first request of a restored session also settles the
   * exchange: only the reply that brought the new token told of the session.
   */
  static async isCurrent(ctx: HttpContext) {
    const replaced = ctx.session.get(REPLACED_TOKEN_KEY)
    if (replaced !== undefined) {
      await this.#markReplaced(db, Number(replaced))
      ctx.session.forget(REPLACED_TOKEN_KEY)
    }
    let family: number | undefined = ctx.session.get(FAMILY_KEY)
    if (family === undefined) {
      // Signed in with the box ticked just now, or before families existed.
      const held = this.#held(ctx)
      const row = held && (await this.#find(db, held))
      if (!row) return true
      family = familyOf(row)
      ctx.session.put(FAMILY_KEY, family)
    }
    return !(await this.#ofFamily(db, family).whereNotNull('revoked_at').first())
  }

  /** Signing out: this device's tokens all go, the replaced ones too. */
  static async forget(ctx: HttpContext) {
    const held = this.#held(ctx)
    const row = held && (await this.#find(db, held))
    if (row) await this.#revoke(db, familyOf(row))
  }

  /** Signing out everywhere. */
  static async forgetAll(user: User) {
    await db.from(TABLE).where('tokenable_id', user.id).delete()
  }

  static #held(ctx: HttpContext) {
    return RememberMeToken.decode(
      ctx.request.encryptedCookie(ctx.auth.use('web').rememberMeKeyName)
    )
  }

  /** The token's row, if the secret is right. It may have expired, or been replaced or revoked. */
  static async #find(
    client: typeof db | TransactionClientContract,
    { identifier, secret }: { identifier: string; secret: Secret<string> }
  ) {
    const row: Row | null = await client.from(TABLE).where('id', Number(identifier)).first()
    return row && safeEqual(row.hash, sha256(secret.release())) ? row : null
  }

  static async #exchange(
    trx: TransactionClientContract,
    held: { identifier: string; secret: Secret<string> }
  ): Promise<Exchange> {
    const row = await this.#find(trx, held)
    const now = Date.now()
    if (!row || row.revoked_at !== null || msOf(row.expires_at) < now) return { outcome: 'refused' }
    const userId = row.tokenable_id
    const family = familyOf(row)
    if (row.replaced_at !== null && msOf(row.replaced_at) + LEEWAY_MS < now) {
      await this.#revoke(trx, family)
      return { outcome: 'reused', userId }
    }
    // It came back with this token, so it has no more need of the one before.
    if (row.replaces !== null) await this.#markReplaced(trx, row.replaces)

    /**
     * The same new token however often this one asks. We keep only hashes, so
     * its secret is worked out again each time, from the old secret, which
     * only the device has, and APP_KEY, which only the server has.
     */
    const secret = createHmac('sha256', env.get('APP_KEY').release())
      .update(`remember-me successor:${row.id}:${held.secret.release()}`)
      .digest('base64url')
    const hash = sha256(secret)
    const successor = () => trx.from(TABLE).where('hash', hash).first() as Promise<Row | null>
    let next = await successor()
    if (!next) {
      await trx.from(TABLE).where('expires_at', '<', new Date(now)).delete()
      const { expiresAt } = RememberMeToken.createTransientToken(userId, 1, REMEMBER_FOR)
      await trx.table(TABLE).insert({
        tokenable_id: userId,
        hash,
        family,
        replaces: row.id,
        created_at: new Date(now),
        updated_at: new Date(now),
        expires_at: expiresAt,
      })
      next = (await successor())!
    }
    const token = new RememberMeToken({
      identifier: next.id,
      tokenableId: userId,
      hash,
      createdAt: new Date(now),
      updatedAt: new Date(now),
      expiresAt: new Date(next.expires_at),
      secret: new Secret(secret),
    })
    return {
      outcome: 'restored',
      userId,
      family,
      replaced: row.id,
      value: token.value!.release(),
    }
  }

  static #ofFamily(client: typeof db | TransactionClientContract, family: number) {
    return client.from(TABLE).where((query) => query.where('family', family).orWhere('id', family))
  }

  static async #revoke(client: typeof db | TransactionClientContract, family: number) {
    await this.#ofFamily(client, family).whereNull('revoked_at').update({ revoked_at: new Date() })
  }

  static async #markReplaced(client: typeof db | TransactionClientContract, id: number) {
    await client
      .from(TABLE)
      .where('id', id)
      .whereNull('replaced_at')
      .update({ replaced_at: new Date() })
  }
}
