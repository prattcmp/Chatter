import db from '@adonisjs/lucid/services/db'
import { transact } from '#services/database'
import { AnonymousError, hashToken, inMonths, notFound, tokenMatches } from '#services/anonymous'
import PassService, { type Pass } from '#services/pass_service'

const IDLE_MONTHS = 24
/** About 2 GB, counted in base64 characters; just under what `vaults.bytes` (int) holds. */
export const MAX_VAULT_BYTES = 2_000_000_000
/** Most a single sync response carries (the client asks again for more). */
const PAGE_ITEMS = 200

/** Most characters of blobs one answer carries, unless it's a single one. */
const ANSWER_CHARACTERS = 8_000_000

export type VaultWrite = { key: string; base: number; body: string }

/**
 * Encrypted storage for someone's chat list, chat keys, contacts and
 * history, or in one of its own for their Private mail (shared/mail/vault).
 * Its id and token come from their encryption keys, so their browsers can
 * all find it and nothing here says whose it is, or what it's for.
 */
export default class VaultService {
  static async create(input: { pass: Pass; id: string; token: string }) {
    await transact(async (trx) => {
      const existing = await trx.from('vaults').where('id', input.id).first()
      if (existing) {
        if (tokenMatches(input.token, existing.token_hash)) return
        throw new AnonymousError(409, 'taken')
      }
      await PassService.spend(input.pass, trx)
      await trx.table('vaults').insert({
        id: input.id,
        token_hash: hashToken(input.token),
        seq: 0,
        bytes: 0,
        expires_on: inMonths(IDLE_MONTHS),
      })
    })
  }

  /** Items written after `after`, oldest first. */
  static async changes(input: { id: string; token: string; after: number }) {
    const vault = await db.from('vaults').where('id', input.id).first()
    if (!vault || !tokenMatches(input.token, vault.token_hash)) throw notFound()
    const expiration = inMonths(IDLE_MONTHS)
    if (vault.expires_on < expiration) {
      await db.from('vaults').where('id', input.id).update({ expires_on: expiration })
    }
    const rows = await db
      .from('vault_items')
      .where('vault_id', input.id)
      .where('seq', '>', input.after)
      .orderBy('seq')
      .limit(PAGE_ITEMS)
    return {
      items: rows.map((r) => ({ key: r.key, seq: r.seq, body: r.body })),
      more: rows.length === PAGE_ITEMS,
    }
  }

  /**
   * Writes each item only if it's still at the version (`base`) the browser
   * last saw, 0 for new ones. The rest come back as conflicts to merge, so
   * two browsers never overwrite each other.
   */
  static async write(input: { id: string; token: string; items: VaultWrite[] }) {
    return transact(async (trx) => {
      const vault = await trx.from('vaults').where('id', input.id).first()
      if (!vault || !tokenMatches(input.token, vault.token_hash)) throw notFound()
      let { seq, bytes } = vault as { seq: number; bytes: number }
      const saved: { key: string; seq: number }[] = []
      const conflicts: { key: string; seq: number; body: string | null }[] = []

      for (const item of input.items) {
        const where = { vault_id: input.id, key: item.key }
        const current = await trx.from('vault_items').where(where).first()
        if ((current?.seq ?? 0) !== item.base) {
          conflicts.push({ key: item.key, seq: current?.seq ?? 0, body: current?.body ?? null })
          continue
        }
        seq++
        bytes += item.body.length - (current?.body.length ?? 0)
        if (current) await trx.from('vault_items').where(where).update({ seq, body: item.body })
        else await trx.table('vault_items').insert({ ...where, seq, body: item.body })
        saved.push({ key: item.key, seq })
      }
      if (bytes > MAX_VAULT_BYTES && bytes > vault.bytes) throw new AnonymousError(413, 'full')
      await trx.from('vaults').where('id', input.id).update({ seq, bytes })
      return { saved, conflicts }
    })
  }

  /**
   * Deletes a vault with everything in it (its items and images cascade),
   * when its account is deleted. Only with its token; a wrong one looks
   * like a vault that doesn't exist.
   */
  static async remove(input: { id: string; token: string }) {
    await transact(async (trx) => {
      await this.owned(trx, input)
      await trx.from('vaults').where('id', input.id).delete()
    })
  }

  private static async owned(trx: { from: typeof db.from }, input: { id: string; token: string }) {
    const vault = await trx.from('vaults').where('id', input.id).first()
    if (!vault || !tokenMatches(input.token, vault.token_hash)) throw notFound()
    return vault as { id: string; bytes: number }
  }

  /**
   * Keeps an image. Every browser that saves it writes the same key, so the
   * first one wins and the rest change nothing. It counts towards the
   * vault's size like everything else.
   */
  static async putBlob(input: { id: string; token: string; key: string; body: string }) {
    await transact(async (trx) => {
      const vault = await this.owned(trx, input)
      const where = { vault_id: input.id, key: input.key }
      if (await trx.from('vault_blobs').where(where).first()) return
      const bytes = vault.bytes + input.body.length
      if (bytes > MAX_VAULT_BYTES) throw new AnonymousError(413, 'full')
      await trx.table('vault_blobs').insert({ ...where, body: input.body })
      await trx.from('vaults').where('id', input.id).update({ bytes })
    })
  }

  /** Several at once, in one step. */
  static async putBlobs(input: {
    id: string
    token: string
    blobs: { key: string; body: string }[]
  }) {
    await transact(async (trx) => {
      const vault = await this.owned(trx, input)
      const keys = input.blobs.map(({ key }) => key)
      const there = await trx
        .from('vault_blobs')
        .where('vault_id', input.id)
        .whereIn('key', keys)
        .select('key')
      const known = new Set(there.map((row) => row.key as string))
      let { bytes } = vault
      for (const { key, body } of input.blobs) {
        if (known.has(key)) continue
        known.add(key)
        bytes += body.length
        await trx.table('vault_blobs').insert({ vault_id: input.id, key, body })
      }
      if (bytes > MAX_VAULT_BYTES) throw new AnonymousError(413, 'full')
      await trx.from('vaults').where('id', input.id).update({ bytes })
    })
  }

  /**
   * Several at once, as many as fit in one answer (`body` null: there's no
   * such one). The browser asks again for those that aren't in it.
   */
  static async getBlobs(input: { id: string; token: string; keys: string[] }) {
    await this.owned(db, input)
    const sizes = await db
      .from('vault_blobs')
      .where('vault_id', input.id)
      .whereIn('key', input.keys)
      .select('key', db.raw('length(body) as size'))
    const size = new Map(sizes.map((row) => [row.key as string, Number(row.size)]))
    const blobs: { key: string; body: string | null }[] = []
    let characters = 0
    for (const key of new Set(input.keys)) {
      characters += size.get(key) ?? 0
      if (blobs.length && characters > ANSWER_CHARACTERS) break
      blobs.push({ key, body: null })
    }
    const rows = await db
      .from('vault_blobs')
      .where('vault_id', input.id)
      .whereIn(
        'key',
        blobs.map(({ key }) => key)
      )
      .select('key', 'body')
    const bodies = new Map(rows.map((row) => [row.key as string, row.body as string]))
    return { blobs: blobs.map(({ key }) => ({ key, body: bodies.get(key) ?? null })) }
  }

  /** Deletes items for good, if they haven't changed since `base`. */
  static async forget(input: {
    id: string
    token: string
    items: { key: string; base: number }[]
  }) {
    await transact(async (trx) => {
      const vault = await this.owned(trx, input)
      let freed = 0
      for (const { key, base } of input.items) {
        const where = { vault_id: input.id, key, seq: base }
        const row = await trx
          .from('vault_items')
          .where(where)
          .select(trx.raw('length(body) as size'))
          .first()
        if (!row) continue
        await trx.from('vault_items').where(where).delete()
        freed += Number(row.size)
      }
      if (!freed) return
      await trx
        .from('vaults')
        .where('id', input.id)
        .update({ bytes: Math.max(0, vault.bytes - freed) })
    })
  }

  /** `body` is null if there's no such image. */
  static async getBlob(input: { id: string; token: string; key: string }) {
    await this.owned(db, input)
    const row = await db.from('vault_blobs').where({ vault_id: input.id, key: input.key }).first()
    return { body: (row?.body as string | undefined) ?? null }
  }

  static async removeBlobs(input: { id: string; token: string; keys: string[] }) {
    await transact(async (trx) => {
      const vault = await this.owned(trx, input)
      const rows = await trx
        .from('vault_blobs')
        .where('vault_id', input.id)
        .whereIn('key', input.keys)
        .select('key', trx.raw('length(body) as size'))
      if (!rows.length) return
      const freed = rows.reduce((sum, row) => sum + Number(row.size), 0)
      await trx.from('vault_blobs').where('vault_id', input.id).whereIn('key', input.keys).delete()
      await trx
        .from('vaults')
        .where('id', input.id)
        .update({ bytes: Math.max(0, vault.bytes - freed) })
    })
  }
}
