import { setTimeout as sleep } from 'node:timers/promises'
import type { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'

const ATTEMPTS = 10

/**
 * A transaction that behaves as if it ran alone, so it can check something
 * and then act on it (hand out a key once, stay under a limit).
 *
 * SQLite's single connection already guarantees that. On MySQL, when two
 * collide, one is undone and `work` runs again: keep anything but database
 * work out of it, and load the models it saves inside it.
 */
export async function transact<T>(work: (trx: TransactionClientContract) => Promise<T>) {
  if (db.connection().dialect.name !== 'mysql') return db.transaction(work)
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(work, { isolationLevel: 'serializable' })
    } catch (error) {
      if ((error as { code?: string }).code !== 'ER_LOCK_DEADLOCK' || attempt === ATTEMPTS) {
        throw error
      }
      await sleep(Math.random() * 20 * attempt)
    }
  }
}

/** Whether a unique index refused the row: someone else took the value first. */
export function isDuplicate(error: unknown) {
  const code = (error as { code?: string }).code ?? ''
  return code === 'ER_DUP_ENTRY' || code.startsWith('SQLITE_CONSTRAINT')
}

/**
 * `at` for a query that bypasses the models. SQLite compares times as text,
 * so there a column must always be written with the same offset; MySQL
 * refuses offsets like "Z" and gets local time, as the models write it.
 */
export function sqlTime(at: DateTime) {
  const { name, dateTimeFormat } = db.connection().dialect
  return name === 'mysql' ? at.toLocal().toFormat(dateTimeFormat) : at.toSQL()!
}

/** A time as models store it (Lucid's own format), to write to or compare with their columns. */
export function storedTime(at: DateTime) {
  return at.setZone('local').toFormat(db.connection().dialect.dateTimeFormat)
}
