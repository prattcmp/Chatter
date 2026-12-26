import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { pendingMigrations } from '#services/pending_migrations'
import { resetDatabase } from '#tests/helpers'

test.group('Migrations not run yet (the pnpm dev warning)', (group) => {
  group.each.setup(resetDatabase)

  test('none on a database that has run them all', async ({ assert }) => {
    assert.deepEqual(await pendingMigrations(), [])
  })

  test('names the ones a database is missing', async ({ assert, cleanup }) => {
    const last = await db.from('adonis_schema').orderBy('id', 'desc').first()
    await db.from('adonis_schema').where('id', last.id).delete()
    cleanup(async () => {
      await db.table('adonis_schema').insert(last)
    })
    assert.deepEqual(await pendingMigrations(), [last.name])
  })
})
