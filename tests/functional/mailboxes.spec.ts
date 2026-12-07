import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { RSABSSA } from '@cloudflare/blindrsa-ts'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import { pruneExpired } from '#services/anonymous'
import PassService, { PASSES_PER_DAY, type Pass } from '#services/pass_service'
import { fromB64, randomBytes, toB64 } from '#shared/e2ee/bytes'
import { verifyBundle } from '#shared/e2ee/keys'
import { TestDevice, call } from '#tests/e2ee_helpers'
import { overrideConfig } from '#tests/helpers'

const suite = RSABSSA.SHA384.PSS.Randomized()
const newId = () => toB64(randomBytes(16))
const newToken = () => toB64(randomBytes(32))

/** As a browser gets them: blinded while signed in, unblinded locally. */
async function getPasses(client: ApiClient, user: User, count: number) {
  const { keyId, spki } = await bodyOf(call(client, user, null, 'get', '/door/pass-key'))
  const key = await crypto.subtle.importKey(
    'spki',
    fromB64(spki),
    { name: 'RSA-PSS', hash: 'SHA-384' },
    true,
    ['verify']
  )
  const blanks = await Promise.all(
    Array.from({ length: count }, async () => {
      const message = suite.prepare(randomBytes(32))
      return { message, ...(await suite.blind(key, message)) }
    })
  )
  const blinded = blanks.map((b) => toB64(b.blindedMsg))
  const response = await call(client, user, null, 'post', '/door/passes', { keyId, blinded })
  response.assertStatus(200)
  const { signatures } = response.body() as { signatures: string[] }
  const passes: Pass[] = await Promise.all(
    blanks.map(async ({ message, inv }, i) => ({
      keyId,
      message: toB64(message),
      signature: toB64(await suite.finalize(key, message, fromB64(signatures[i]), inv)),
    }))
  )
  return { passes, blinded, signatures }
}

/** A request with nothing but its body, like the browser's. */
async function anon(operation: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/m/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as any,
  }
}

const statusOf = async (request: PromiseLike<{ status: number }>) => {
  const { status } = await request
  return status
}

/** The JSON body of either kind of response (`body` is a method on Japa's). */
const bodyOf = async (request: PromiseLike<{ body: any }>) => {
  const response = await request
  return typeof response.body === 'function' ? response.body() : response.body
}

async function newMailbox(pass: Pass) {
  const box = { id: newId(), read: newToken(), send: newToken() }
  const { status } = await anon('mailbox/create', {
    ...box,
    pass,
    bundle: 'keys',
    oneTime: { batch: 'b', keys: ['k1', 'k2'] },
  })
  return { ...box, status }
}

const readOf = ({ id, read }: { id: string; read: string }) => ({ id, read })

test.group('Anonymous mailboxes', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('delivers to whoever holds the read token, once', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const box = await newMailbox(passes[0])
    assert.equal(box.status, 200)

    const message = { id: box.id, send: box.send, ref: newId(), body: 'sealed' }
    const sent = await anon('mailbox/send', { messages: [message] })
    assert.deepEqual(sent.body, { gone: [], full: [] })
    await anon('mailbox/send', { messages: [message] }) // a retry

    const { body } = await anon('mailbox/read', { boxes: [readOf(box)] })
    assert.deepEqual(body.open, [box.id])
    assert.lengthOf(body.messages, 1)
    assert.equal(body.messages[0].body, 'sealed')

    await anon('mailbox/ack', { boxes: [readOf(box)], ids: [body.messages[0].id] })
    const after = await anon('mailbox/read', { boxes: [readOf(box)] })
    assert.lengthOf(after.body.messages, 0)
  })

  test('wrong tokens can neither send, read, ack nor delete', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const box = await newMailbox(passes[0])
    const good = { id: box.id, send: box.send, ref: newId(), body: 'sealed' }
    await anon('mailbox/send', { messages: [good] })

    // The read token can't send, and the send token can't read.
    const sent = await anon('mailbox/send', {
      messages: [{ ...good, ref: newId(), send: box.read }],
    })
    assert.deepEqual(sent.body.gone, [box.id])
    const thief = [{ id: box.id, read: box.send }]
    const read = await anon('mailbox/read', { boxes: thief })
    assert.deepEqual(read.body, { open: [], low: [], messages: [] })
    const [{ id }] = await db.from('mailbox_messages').select('id')
    await anon('mailbox/ack', { boxes: thief, ids: [id] })
    await anon('mailbox/remove', { boxes: thief })

    const mine = await anon('mailbox/read', { boxes: [readOf(box)] })
    assert.lengthOf(mine.body.messages, 1)

    // A wrong token looks exactly like a mailbox that doesn't exist.
    const wrong = await anon('mailbox/bundle', { id: box.id, send: box.read })
    const missing = await anon('mailbox/bundle', { id: newId(), send: box.send })
    assert.deepEqual([wrong.status, wrong.body], [missing.status, missing.body])
  })

  test('a watcher hears about new messages in its own mailboxes only', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 2)
    const mine = await newMailbox(passes[0])
    const other = await newMailbox(passes[1])

    const abort = new AbortController()
    const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/m/mailbox/watch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boxes: [readOf(mine), { id: other.id, read: other.send }] }),
      signal: abort.signal,
    })
    const reader = response.body!.getReader()
    await reader.read() // connected
    for (const box of [other, mine]) {
      await anon('mailbox/send', {
        messages: [{ id: box.id, send: box.send, ref: newId(), body: 'sealed' }],
      })
    }
    const { value } = await reader.read()
    assert.equal(new TextDecoder().decode(value), `${mine.id}\n`)
    abort.abort()
  })

  test('requests with a cookie are refused, and none get a session', async ({ assert }) => {
    const boxes = [{ id: newId(), read: newToken() }]
    const withCookie = await anon('mailbox/read', { boxes }, { Cookie: 'adonis-session=abc' })
    assert.equal(withCookie.status, 400)

    const plain = await anon('mailbox/read', { boxes })
    assert.equal(plain.status, 200)
    assert.isNull(plain.headers.get('set-cookie'))
    assert.lengthOf(await db.from('sessions'), 0)
    assert.equal(await statusOf(anon('mailbox/nope', {})), 404)
    assert.equal(await statusOf(anon('constructor', {})), 404)
  })

  test('only invitations, the daily pass count and opt-in notifications are tied to an account', async ({
    assert,
  }) => {
    const tied: string[] = []
    for (const table of [
      'mailboxes',
      'mailbox_messages',
      'mailbox_prekeys',
      'mailbox_notifications',
      'chat_boards',
      'chat_board_entries',
      'vaults',
      'vault_items',
      'pass_keys',
      'spent_passes',
      'pass_allowances',
      'chat_invitations',
    ]) {
      const columns = Object.keys(await db.connection().columnsInfo(table))
      for (const column of columns) {
        assert.notMatch(column, /created|updated|_at$|(^|_)ip(_|$)/i, `${table}.${column}`)
        if (/user|device_id|registration/.test(column)) tied.push(`${table}.${column}`)
      }
    }
    assert.deepEqual(tied, [
      'mailbox_notifications.registration_id',
      'pass_allowances.user_id',
      'chat_invitations.recipient_device_id',
    ])
  })
})

test.group('Anonymous passes', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('what the server signs never shows up again when the pass is spent', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes, blinded, signatures } = await getPasses(client, ada, 3)
    const seen = [...blinded, ...signatures]
    for (const pass of passes) {
      assert.notInclude(seen, pass.message)
      assert.notInclude(seen, pass.signature)
      assert.equal(await statusOf(newMailbox(pass)), 200)
    }
  })

  test('a pass works once, and a forged one never', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 2)
    const box = await newMailbox(passes[0])
    assert.equal(box.status, 200)
    assert.equal(await statusOf(newMailbox(passes[0])), 402)
    assert.equal(await statusOf(newMailbox({ ...passes[1], message: newToken() })), 402)

    // Retrying the same mailbox doesn't need another one.
    const again = await anon('mailbox/create', {
      ...box,
      pass: passes[0],
      bundle: 'keys',
      oneTime: { batch: 'b', keys: ['k1', 'k2'] },
    })
    assert.equal(again.status, 200)

    // A refused request doesn't use the pass up.
    const taken = await anon('mailbox/create', {
      id: box.id,
      read: newToken(),
      send: newToken(),
      pass: passes[1],
      bundle: 'keys',
      oneTime: { batch: 'b', keys: ['k1', 'k2'] },
    })
    assert.equal(taken.status, 409)
    assert.equal(await statusOf(newMailbox(passes[1])), 200)
  })

  test('accounts get a daily allowance', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    await getPasses(client, ada, 1)
    await db.from('pass_allowances').update({ issued: PASSES_PER_DAY })
    const { keyId } = await PassService.publicKey()
    const blinded = [toB64(new Uint8Array(256).fill(1))]
    const refused = await call(client, ada, null, 'post', '/door/passes', { keyId, blinded })
    refused.assertStatus(429)

    await db.from('pass_allowances').update({ day: '2020-01-01' })
    await getPasses(client, ada, 1)
    const allowance = await db.from('pass_allowances').first()
    assert.equal(allowance.issued, 1)
  })
})

test.group('Boards and vaults', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('members add to a board; outsiders see nothing', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const board = { id: newId(), token: newToken() }
    await anon('board/create', { ...board, pass: passes[0] })
    const ref = newId()
    await anon('board/post', { ...board, ref, body: 'first' })
    await anon('board/post', { ...board, ref, body: 'overwrite' })
    await anon('board/post', { ...board, ref: newId(), body: 'second' })

    const { body } = await anon('board/read', { ...board, after: 0 })
    assert.deepEqual(
      body.entries.map((e: { body: string }) => e.body),
      ['first', 'second']
    )
    const outsider = await anon('board/read', { id: board.id, token: newToken(), after: 0 })
    assert.equal(outsider.status, 404)
  })

  test('two browsers writing the same vault item get a conflict, not a lost write', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const vault = { id: newId(), token: newToken() }
    await anon('vault/create', { ...vault, pass: passes[0] })
    const key = newToken()
    const write = (base: number, body: string) =>
      anon('vault/write', { ...vault, items: [{ key, base, body }] })

    const first = await write(0, 'one')
    assert.deepEqual(first.body.saved, [{ key, seq: 1 }])
    const stale = await write(0, 'two')
    assert.deepEqual(stale.body, { saved: [], conflicts: [{ key, seq: 1, body: 'one' }] })
    const merged = await write(1, 'both')
    assert.deepEqual(merged.body.saved, [{ key, seq: 2 }])

    const changes = await anon('vault/read', { ...vault, after: 1 })
    assert.deepEqual(changes.body, { items: [{ key, seq: 2, body: 'both' }], more: false })
    const outsider = await anon('vault/read', { id: vault.id, token: newToken(), after: 0 })
    assert.equal(outsider.status, 404)
  })

  test('expired data is deleted', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 2)
    const old = await newMailbox(passes[0])
    const kept = await newMailbox(passes[1])
    for (const { id, send } of [old, kept]) {
      await anon('mailbox/send', { messages: [{ id, send, ref: newId(), body: 'sealed' }] })
    }
    await db.from('mailboxes').where('id', old.id).update({ expires_on: '2020-01-01' })
    await pruneExpired()
    const left = await db.from('mailbox_messages')
    assert.deepEqual(
      left.map((m) => m.mailbox_id),
      [kept.id]
    )
  })
})

test.group('Front door', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('looks the same with and without an account', async ({ client, assert, cleanup }) => {
    const { mails } = mail.fake()
    cleanup(() => mail.restore())
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const device = await TestDevice.create(client, grace)
    const { passes } = await getPasses(client, ada, 5)

    const shape = (value: unknown) =>
      JSON.stringify(value, (_, v) => (typeof v === 'string' ? v.length : v)).replaceAll(
        /"id":\d+/g,
        '"id"'
      )
    const real = await anon('door/lookup', { pass: passes[0], address: 'grace@example.com' })
    const decoy = await anon('door/lookup', { pass: passes[1], address: 'nobody@example.com' })
    assert.equal(shape(real.body), shape(decoy.body))
    verifyBundle(real.body.bundles[0])
    verifyBundle(decoy.body.bundles[0])
    const again = await anon('door/lookup', { pass: passes[2], address: 'Nobody@Example.com' })
    assert.deepEqual(again.body, decoy.body)

    const invite = (pass: Pass, address: string, deviceId: string) =>
      anon('door/invite', {
        pass,
        address,
        ref: newId(),
        envelopes: [{ deviceId, body: `for ${address}` }],
      })
    const a = await invite(passes[3], 'grace@example.com', device.deviceId)
    const b = await invite(passes[4], 'nobody@example.com', decoy.body.bundles[0].deviceId)
    assert.deepEqual([a.status, a.body], [b.status, b.body])
    assert.lengthOf(await db.from('chat_invitations'), 2)

    // Grace picks hers up; only the person without an account is emailed.
    const waiting = await bodyOf(device.call(client, 'get', '/door/invitations'))
    assert.deepEqual(
      waiting.invitations.map((i: { body: string }) => i.body),
      ['for grace@example.com']
    )
    await device.call(client, 'post', '/door/invitations/ack', { ids: [waiting.invitations[0].id] })
    const left = await bodyOf(device.call(client, 'get', '/door/invitations'))
    assert.lengthOf(left.invitations, 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    mails.assertQueuedCount(1)
  })

  test("an invitation can't be slipped to someone else's browser", async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const linus = await User.create({ email: 'linus@example.com', fullName: 'Linus' })
    await TestDevice.create(client, grace)
    const other = await TestDevice.create(client, linus)
    const { passes } = await getPasses(client, ada, 1)
    await anon('door/invite', {
      pass: passes[0],
      address: 'grace@example.com',
      ref: newId(),
      envelopes: [{ deviceId: other.deviceId, body: 'sealed' }],
    })
    const waiting = await bodyOf(other.call(client, 'get', '/door/invitations'))
    assert.lengthOf(waiting.invitations, 0)
  })

  test('contact cards reach their owner and never look alike', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const device = await TestDevice.create(client, grace)
    const { card: first } = await bodyOf(call(client, grace, null, 'get', '/door/card'))
    const { card: second } = await bodyOf(call(client, grace, null, 'get', '/door/card'))
    const { card: adas } = await bodyOf(call(client, ada, null, 'get', '/door/card'))
    assert.notEqual(first, second)
    assert.equal(first.length, adas.length)

    const { passes } = await getPasses(client, ada, 2)
    const found = await anon('door/lookup', { pass: passes[0], card: second })
    assert.equal(found.body.bundles[0].deviceId, device.deviceId)
    const forged = await anon('door/lookup', { pass: passes[1], card: `${second.slice(0, -2)}xx` })
    assert.equal(forged.status, 422)
  })
})
