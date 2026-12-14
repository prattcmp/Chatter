import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

test.group('Vault', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test("the server can't pass an old copy of an item off as new", async ({ client, assert }) => {
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada',
      emailVerifiedAt: DateTime.now(),
    })
    const laptop = await TestBrowser.open(client, ada)
    const phone = await TestBrowser.open(client, ada, laptop)

    await laptop.chat.setImages('ask')
    const newest = () => db.from('vault_items').orderBy('seq', 'desc').first()
    const old = await newest()
    await laptop.chat.setImages('auto')
    await phone.chat.catchUp()
    assert.equal(phone.chat.images(), 'auto')

    // The old sealed copy, sent again as the newest change.
    const { seq } = await db.from('vaults').where('id', old.vault_id).first()
    await db
      .from('vaults')
      .where('id', old.vault_id)
      .update({ seq: seq + 1 })
    await db
      .from('vault_items')
      .where({ vault_id: old.vault_id, key: old.key })
      .update({ seq: seq + 1, body: old.body })

    await phone.chat.catchUp()
    await laptop.chat.catchUp()
    assert.equal(phone.chat.images(), 'auto')
    assert.equal(laptop.chat.images(), 'auto')

    // Real changes still get through.
    await phone.chat.setImages('ask')
    await laptop.chat.catchUp()
    assert.equal(laptop.chat.images(), 'ask')
  }).timeout(60_000)
})
