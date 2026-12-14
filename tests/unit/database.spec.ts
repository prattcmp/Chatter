import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hashToken, inDays } from '#services/anonymous'
import MailboxService, { ONE_TIME_PER_HOUR } from '#services/mailbox_service'
import { resetDatabase } from '#tests/helpers'

test.group('Transactions that overlap', (group) => {
  group.each.setup(resetDatabase)

  test('a one-time key is never handed out twice', async ({ assert }) => {
    const id = 'a'.repeat(22)
    await db.table('mailboxes').insert({
      id,
      read_hash: hashToken('read'),
      send_hash: hashToken('send'),
      bundle: '{}',
      expires_on: inDays(1),
    })
    for (let i = 0; i < 12; i++) {
      await db.table('mailbox_prekeys').insert({ mailbox_id: id, batch: '{}', body: `key ${i}` })
    }

    // As many as one sender may take in an hour (L-D).
    const taken = await Promise.all(
      Array.from({ length: ONE_TIME_PER_HOUR }, () => MailboxService.bundle({ id, send: 'send' }))
    )
    assert.lengthOf(new Set(taken.map(({ oneTime }) => oneTime?.key)), ONE_TIME_PER_HOUR)
    assert.isTrue(taken.every(({ oneTime }) => oneTime))
  })
})
