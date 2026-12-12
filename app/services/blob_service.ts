import db from '@adonisjs/lucid/services/db'
import { transact } from '#services/database'
import { AnonymousError, hashToken, inDays, notFound, tokenMatches } from '#services/anonymous'
import PassService, { type Pass } from '#services/pass_service'

/**
 * Images on their way to a chat, each sealed once for all its members.
 * Uploading one costs a pass, so nobody can fill the server for free, and
 * the pass can't be traced to who spent it.
 */
export default class BlobService {
  static async put(input: { pass: Pass; id: string; token: string; body: string; days: number }) {
    await transact(async (trx) => {
      if (await trx.from('blobs').where('id', input.id).first()) {
        throw new AnonymousError(409, 'taken')
      }
      await PassService.spend(input.pass, trx)
      await trx.table('blobs').insert({
        id: input.id,
        token_hash: hashToken(input.token),
        body: input.body,
        expires_on: inDays(input.days),
      })
    })
  }

  static async get(input: { id: string; token: string }) {
    const blob = await db.from('blobs').where('id', input.id).first()
    if (!blob || !tokenMatches(input.token, blob.token_hash)) throw notFound()
    return { body: blob.body as string }
  }
}
