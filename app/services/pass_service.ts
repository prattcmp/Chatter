import {
  type KeyObject,
  constants,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  verify,
} from 'node:crypto'
import { promisify } from 'node:util'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import db from '@adonisjs/lucid/services/db'
import { transact } from '#services/database'
import encryption from '@adonisjs/core/services/encryption'
import type User from '#models/user'
import { AnonymousError, hashToken, inDays, today } from '#services/anonymous'

/** Enough to set up a new browser with a couple of hundred chats. */
export const PASSES_PER_DAY = 300
const MODULUS_BITS = 2048
const SIGN_DAYS = 30
const PURPOSE = 'pass-key'

export type Pass = { keyId: string; message: string; signature: string }

type PassKey = { id: string; publicKey: KeyObject; privateKey: KeyObject; signsUntil: string }

/**
 * Anonymous passes (RFC 9474 blind RSA, RSABSSA-SHA384-PSS-Randomized).
 *
 * A signed-in browser has passes signed without showing them to us, then
 * spends them later without a cookie. We can check that we signed a pass,
 * but not for whom. They only limit abuse: they protect no content.
 *
 * Everyone gets the same key. A key per person would make passes traceable.
 */
export default class PassService {
  private static keys = new Map<string, PassKey>()
  private static creating: Promise<PassKey> | null = null

  private static load(row: {
    id: string
    public_key: string
    private_key: string
    signs_until: string
  }) {
    const cached = this.keys.get(row.id)
    if (cached) return cached
    const pem = encryption.decrypt<string>(row.private_key, PURPOSE)
    if (!pem) return null // APP_KEY changed
    const key: PassKey = {
      id: row.id,
      publicKey: createPublicKey(row.public_key),
      privateKey: createPrivateKey(pem),
      signsUntil: row.signs_until,
    }
    this.keys.set(row.id, key)
    return key
  }

  /** The key signing today, made when the last one's month is up. */
  private static async current(): Promise<PassKey> {
    const row = await db
      .from('pass_keys')
      .where('signs_until', '>=', today()!)
      .orderBy('signs_until', 'desc')
      .first()
    const key = row && this.load(row)
    if (key) return key
    this.creating ??= this.create().finally(() => (this.creating = null))
    return this.creating
  }

  private static async create() {
    const pair = await promisify(generateKeyPair)('rsa', { modulusLength: MODULUS_BITS })
    const row = {
      id: randomBytes(16).toString('base64url'),
      public_key: pair.publicKey.export({ type: 'spki', format: 'pem' }) as string,
      private_key: encryption.encrypt(
        pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
        { purpose: PURPOSE }
      ),
      signs_until: inDays(SIGN_DAYS)!,
      expires_on: inDays(SIGN_DAYS * 2)!,
    }
    await db.table('pass_keys').insert(row)
    return this.load(row)!
  }

  static async publicKey() {
    const key = await this.current()
    return {
      keyId: key.id,
      spki: key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    }
  }

  /** Signs blinded passes for `user`, within today's allowance. */
  static async issue(user: User, keyId: string, blinded: string[]) {
    const key = await this.current()
    if (key.id !== keyId) throw new AnonymousError(409, 'key_changed')
    const signatures = blinded.map((message) => this.blindSign(key, message))

    await transact(async (trx) => {
      const row = await trx.from('pass_allowances').where('user_id', user.id).first()
      const issued = (row?.day === today() ? row.issued : 0) + blinded.length
      if (issued > PASSES_PER_DAY) throw new AnonymousError(429, 'too_many_passes')
      await trx
        .table('pass_allowances')
        .insert({ user_id: user.id, day: today(), issued })
        .onConflict('user_id')
        .merge()
    })
    return signatures
  }

  /** Raw RSA, as RFC 9474 asks, checked so a faulty result never leaves. */
  private static blindSign(key: PassKey, blinded: string) {
    const input = Buffer.from(blinded, 'base64url')
    try {
      if (input.length !== MODULUS_BITS / 8) throw new Error('length')
      const padding = constants.RSA_NO_PADDING
      const signature = privateDecrypt({ key: key.privateKey, padding }, input)
      if (!publicEncrypt({ key: key.publicKey, padding }, signature).equals(input)) {
        throw new Error('fault')
      }
      return signature.toString('base64url')
    } catch {
      throw new AnonymousError(422, 'invalid')
    }
  }

  /**
   * Uses up a pass, inside the transaction of whatever it pays for: if that
   * fails, the pass is still good.
   */
  static async spend(pass: Pass, trx: TransactionClientContract) {
    const row = await trx
      .from('pass_keys')
      .where('id', pass.keyId)
      .where('expires_on', '>=', today()!)
      .first()
    const key = row && this.load(row)
    const message = Buffer.from(pass.message, 'base64url')
    const valid =
      key &&
      verify(
        'sha384',
        message,
        { key: key.publicKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 48 },
        Buffer.from(pass.signature, 'base64url')
      )
    if (!valid) throw new AnonymousError(402, 'bad_pass')

    // Hash the decoded bytes, so another spelling of it isn't a second pass.
    const hash = hashToken(`${key.id}.${message.toString('base64url')}`)
    if (await trx.from('spent_passes').where('hash', hash).first()) {
      throw new AnonymousError(402, 'bad_pass')
    }
    await trx.table('spent_passes').insert({ hash, expires_on: row.expires_on })
  }
}
