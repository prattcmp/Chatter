import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import testUtils from '@adonisjs/core/services/test_utils'
import { hashToken, inDays } from '#services/anonymous'
import MailboxService from '#services/mailbox_service'

test.group('Transactions that overlap', (group) => {
  group.each.setup(() => testUtils.db().truncate())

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

    const taken = await Promise.all(
      Array.from({ length: 12 }, () => MailboxService.bundle({ id, send: 'send' }))
    )
    assert.lengthOf(new Set(taken.map(({ oneTime }) => oneTime?.key)), 12)
    assert.isTrue(taken.every(({ oneTime }) => oneTime))
  })
})
