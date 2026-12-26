import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'

/**
 * Migrations in database/migrations that this database hasn't run, by the
 * name Lucid records them under (e.g. database/migrations/1797_add_x).
 * A database that has run none (no adonis_schema yet) has all of them.
 */
export async function pendingMigrations() {
  const root = fileURLToPath(app.appRoot)
  const folder = app.migrationsPath()
  const entries = await readdir(folder)
  const files = entries
    .filter((file) => /\.(ts|js)$/.test(file) && !file.endsWith('.d.ts'))
    .map((file) =>
      relative(root, join(folder, file))
        .replace(/\.(ts|js)$/, '')
        .split('\\')
        .join('/')
    )
  const ran = await db
    .from('adonis_schema')
    .select('name')
    .then((rows) => new Set(rows.map((row) => String(row.name))))
    .catch(() => new Set<string>())
  return [...new Set(files)].filter((name) => !ran.has(name)).sort()
}
