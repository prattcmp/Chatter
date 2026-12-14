import db from '@adonisjs/lucid/services/db'
import { transact } from '#services/database'
import { AnonymousError, hashToken, inDays, notFound, tokenMatches } from '#services/anonymous'
import PassService, { type Pass } from '#services/pass_service'

/**
 * Images and videos on their way to a chat, each sealed once for all its
 * members. Uploading one costs a pass, so nobody can fill the server for
 * free, and the pass can't be traced to who spent it.
 *
 * A video comes in parts: the first upload spends the pass and says how
 * many parts there are, and only whoever holds its token adds the rest.
 */
export default class BlobService {
  static async put(input: {
    pass: Pass
    id: string
    token: string
    body: string
    days: number
    parts?: number
  }) {
    await transact(async (trx) => {
      if (await trx.from('blobs').where('id', input.id).first()) {
        throw new AnonymousError(409, 'taken')
      }
      await PassService.spend(input.pass, trx)
      await trx.table('blobs').insert({
        id: input.id,
        token_hash: hashToken(input.token),
        body: input.body,
        parts: input.parts ?? 1,
        expires_on: inDays(input.days),
      })
    })
  }

  /** Adds part `idx` of a video. Sending a part again changes nothing. */
  static async putPart(input: { id: string; token: string; idx: number; body: string }) {
    await transact(async (trx) => {
      const blob = await trx.from('blobs').where('id', input.id).first()
      if (!blob || !tokenMatches(input.token, blob.token_hash)) throw notFound()
      if (input.idx >= Number(blob.parts)) throw new AnonymousError(422, 'no_such_part')
      const where = { blob_id: input.id, idx: input.idx }
      if (await trx.from('blob_parts').where(where).first()) return
      await trx
        .table('blob_parts')
        .insert({ ...where, body: input.body, expires_on: blob.expires_on })
    })
  }

  static async get(input: { id: string; token: string; idx?: number }) {
    const blob = await db.from('blobs').where('id', input.id).first()
    if (!blob || !tokenMatches(input.token, blob.token_hash)) throw notFound()
    if (!input.idx) return { body: blob.body as string }
    const part = await db.from('blob_parts').where({ blob_id: input.id, idx: input.idx }).first()
    if (!part) throw notFound()
    return { body: part.body as string }
  }
}
