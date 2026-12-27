import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import VaultService from '#services/vault_service'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { PrivateDevice } from '#tests/private_mail'

type Note = { text: string; at?: string }

test.group('The vault for Private mail', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.timeout(60_000)

  const two = async () => {
    const laptop = await PrivateDevice.open()
    return { laptop, phone: await PrivateDevice.open(laptop) }
  }

  test('changes made on two devices, also offline, all count', async ({ assert }) => {
    const { laptop, phone } = await two()
    const { id } = await laptop.writing.create({ subject: 'Plans' })
    await laptop.sync()
    await phone.sync()
    // Both offline.
    const [label] = [laptop.settings.addLabel({ name: 'Home', color: 'red' })]
    laptop.mail.setLabels(id, [label.id])
    await phone.mail.update(id, { isStarred: true, flagColor: 'blue' })
    await phone.writing.save(id, { subject: 'Better plans' })
    await laptop.sync()
    await phone.sync()
    await laptop.sync()
    for (const device of [laptop, phone]) {
      const [, message] = device.mail.find(id)
      assert.equal(message.subject, 'Better plans')
      assert.equal(message.flagColor, 'blue')
      assert.deepEqual(message.labelIds, [label.id])
    }
    assert.deepEqual(phone.settings.labels()[0].total, 1)
  })

  test('closed before it reached the server, a change goes with the next sync', async ({
    assert,
  }) => {
    const { laptop, phone } = await two()
    laptop.before = () => {
      throw new TypeError('offline')
    }
    laptop.vault.set('note/one', { text: 'hello' } satisfies Note)
    await laptop.vault.save()
    await assert.rejects(() => laptop.sync(), 'offline')
    await laptop.reload()
    assert.isTrue(laptop.vault.waiting)
    laptop.before = null
    await laptop.sync()
    await phone.sync()
    assert.equal(phone.vault.get<Note>('note/one')?.text, 'hello')
  })

  test('an answer that never came back isn’t taken for another device’s change', async ({
    assert,
  }) => {
    const { laptop, phone } = await two()
    laptop.vault.set('note/one', { text: 'one' })
    laptop.after = () => {
      throw new TypeError('no answer')
    }
    await assert.rejects(() => laptop.sync())
    laptop.after = null
    laptop.vault.set('note/one', { text: 'two' })
    await laptop.sync()
    await phone.sync()
    assert.equal(phone.vault.get<Note>('note/one')?.text, 'two')
    assert.equal(laptop.vault.get<Note>('note/one')?.text, 'two')
  })

  test('of many that claim the same thing at once, one gets it', async ({ assert }) => {
    const { laptop } = await two()
    laptop.vault.set('note/one', { text: 'free' })
    await laptop.sync()
    const all = [laptop]
    while (all.length < 8) all.push(await PrivateDevice.open(laptop))
    const got = await Promise.all(
      all.map((device, n) =>
        device.vault.claim<Note>('note/one', (now) =>
          now.text === 'free' ? { text: `mine ${n}` } : null
        )
      )
    )
    assert.lengthOf(
      got.filter((one) => one),
      1
    )
    await Promise.all(all.map((device) => device.sync()))
    for (const { vault } of all) {
      assert.equal(vault.get<Note>('note/one')?.text, `mine ${got.indexOf(true)}`)
    }
  })

  test('the server can’t bring back what was, or swap one thing for another', async ({
    assert,
  }) => {
    const { laptop, phone } = await two()
    laptop.vault.set('note/one', { text: 'first' })
    laptop.vault.set('note/two', { text: 'other' })
    await laptop.sync()
    await phone.sync()
    const row = (name: string) =>
      db.from('vault_items').where('key', laptop.vault.idOf(name)) as ReturnType<typeof db.from>
    const old = await row('note/one').first()
    const other = await row('note/two').first()
    laptop.vault.set('note/one', { text: 'second' })
    await laptop.sync()
    await phone.sync()

    const next = async () => {
      const { seq } = await db.from('vaults').first()
      await db.from('vaults').update({ seq: seq + 1 })
      return seq + 1
    }
    await row('note/one').update({ body: old.body, seq: await next() })
    await phone.sync()
    assert.equal(phone.vault.get<Note>('note/one')?.text, 'second')
    // And it's put right for everyone.
    await phone.sync()
    await laptop.sync()
    assert.equal(laptop.vault.get<Note>('note/one')?.text, 'second')

    await row('note/one').update({ body: other.body, seq: await next() })
    await laptop.sync()
    assert.equal(laptop.vault.get<Note>('note/one')?.text, 'second')
  })

  test('what’s deleted is gone everywhere, and forgotten once everyone has heard', async ({
    assert,
  }) => {
    const { laptop, phone } = await two()
    laptop.vault.set('note/one', { text: 'hello' })
    await laptop.vault.putBlobs([{ name: 'blob/one', bytes: new Uint8Array(5000) }])
    await laptop.sync()
    await phone.sync()
    phone.vault.set('note/one', null)
    await phone.vault.dropBlobs(['blob/one'])
    await phone.sync()
    await laptop.sync()
    assert.isNull(laptop.vault.get('note/one'))
    assert.lengthOf(await db.from('vault_blobs'), 0)
    assert.lengthOf(await db.from('vault_items'), 1)

    // Two months on.
    const id = phone.vault.idOf('note/one')
    const kept = phone.store.kept!.rows.find((one) => one.id === id)!
    kept.value = { gone: DateTime.now().minus({ days: 61 }).toISO() }
    await phone.reload()
    await phone.sync()
    assert.lengthOf(await db.from('vault_items'), 0)
    // Then it can be made again, also by one that still remembers.
    laptop.vault.set('note/one', { text: 'again' })
    await laptop.sync()
    await phone.sync()
    assert.equal(phone.vault.get<Note>('note/one')?.text, 'again')
  })

  test('a device that was away for long starts over, and keeps what it changed', async ({
    assert,
  }) => {
    const { laptop, phone } = await two()
    for (const name of ['one', 'two', 'three']) laptop.vault.set(`note/${name}`, { text: name })
    await laptop.sync()
    await phone.sync()
    laptop.vault.set('note/one', null)
    await laptop.sync()
    // Forgotten for good meanwhile, so the phone never hears.
    await db.from('vault_items').where('key', laptop.vault.idOf('note/one')).delete()
    phone.vault.set('note/two', { text: 'changed on the phone' })
    await phone.vault.save()
    phone.store.kept!.syncedAt = DateTime.now().minus({ days: 50 }).toMillis()
    await phone.reload()
    assert.isNotNull(phone.vault.get('note/one'))
    await phone.sync()
    assert.isNull(phone.vault.get('note/one'))
    assert.equal(phone.vault.get<Note>('note/three')?.text, 'three')
    await laptop.sync()
    assert.equal(laptop.vault.get<Note>('note/two')?.text, 'changed on the phone')
  })

  test('sizes and order say little, and a vault opens with its own token only', async ({
    assert,
  }) => {
    const { laptop } = await two()
    // Short and long, and one that's deleted.
    laptop.vault.set('note/short', { text: 'x' })
    laptop.vault.set('note/longer', { text: 'x'.repeat(400) })
    laptop.vault.set('note/gone', { text: 'x' })
    await laptop.sync()
    laptop.vault.set('note/gone', null)
    await laptop.sync()
    const items = await db.from('vault_items')
    assert.lengthOf(new Set(items.map(({ body }) => body.length)).size === 1 ? [1] : [], 1)

    await laptop.vault.putBlobs(
      [100_000, 100_900].map((size, n) => ({ name: `blob/${n}`, bytes: new Uint8Array(size) }))
    )
    const [a, b] = await db.from('vault_blobs')
    assert.equal(a.body.length, b.body.length)
    // The same thing sealed twice doesn't look the same.
    laptop.vault.set('note/short', { text: 'y' })
    await laptop.sync()
    laptop.vault.set('note/short', { text: 'x' })
    await laptop.sync()
    const now = await db.from('vault_items').where('key', laptop.vault.idOf('note/short')).first()
    assert.isFalse(items.some(({ body }) => body === now.body))

    const wrong = { id: laptop.keys.id, token: laptop.keys.id.padEnd(43, 'A') }
    await assert.rejects(() => VaultService.changes({ ...wrong, after: 0 }))
    // Nothing says whose it is.
    const [vault] = await db.from('vaults')
    assert.notProperty(vault, 'user_id')
  })
})
