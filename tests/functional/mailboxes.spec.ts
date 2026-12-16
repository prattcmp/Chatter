import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { RSABSSA } from '@cloudflare/blindrsa-ts'
import mail from '@adonisjs/mail/services/main'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import User from '#models/user'
import { pruneExpired } from '#services/anonymous'
import MailboxService, { FREE_BOARD_ENTRIES, ONE_TIME_PER_HOUR } from '#services/mailbox_service'
import PassService, { PASSES_PER_DAY, type Pass } from '#services/pass_service'
import { MAX_VAULT_BYTES } from '#services/vault_service'
import { MAX_VIDEO_PARTS } from '#shared/chat/protocol'
import { fromB64, randomBytes, toB64 } from '#shared/e2ee/bytes'
import { verifyBundle } from '#shared/e2ee/keys'
import E2eeService from '#services/e2ee_service'
import { TestDevice, call } from '#tests/e2ee_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import StorageGuard from '#services/storage_guard'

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
  group.each.setup(resetDatabase)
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

  test('a new send token, with the old one kept for a while, then dropped', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const box = await newMailbox(passes[0])
    /** The mailboxes a send with `token` found gone. */
    const send = async (token: string) => {
      const { body } = await anon('mailbox/send', {
        messages: [{ id: box.id, send: token, ref: newId(), body: 'sealed' }],
      })
      return body.gone as string[]
    }
    const fresh = newToken()

    // Only the owner (read token) can change it.
    const stolen = await anon('mailbox/rekey', {
      id: box.id,
      read: box.send,
      send: fresh,
      keepOld: false,
    })
    assert.equal(stolen.status, 404)

    await anon('mailbox/rekey', { id: box.id, read: box.read, send: fresh, keepOld: true })
    assert.deepEqual(await send(box.send), [])
    assert.deepEqual(await send(fresh), [])
    // Asking again is safe, and without keepOld the old one stops working.
    await anon('mailbox/rekey', { id: box.id, read: box.read, send: fresh, keepOld: true })
    assert.deepEqual(await send(box.send), [])
    await anon('mailbox/rekey', { id: box.id, read: box.read, send: fresh, keepOld: false })
    assert.deepEqual(await send(box.send), [box.id])
    assert.deepEqual(await send(fresh), [])
    const bundle = await anon('mailbox/bundle', { id: box.id, send: box.send })
    assert.equal(bundle.status, 404)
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

  test('one-time keys are handed out only a few an hour, whoever asks (L-D)', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const box = { id: newId(), read: newToken(), send: newToken() }
    const keys = Array.from({ length: ONE_TIME_PER_HOUR + 5 }, (_, i) => `k${i}`)
    const created = await anon('mailbox/create', {
      ...box,
      pass: passes[0],
      bundle: 'keys',
      oneTime: { batch: 'b', keys },
    })
    assert.equal(created.status, 200)

    const given = []
    for (let i = 0; i < keys.length; i++) {
      const { body } = await anon('mailbox/bundle', { id: box.id, send: box.send })
      assert.equal(body.bundle, 'keys')
      given.push(body.oneTime)
    }
    assert.lengthOf(given.filter(Boolean), ONE_TIME_PER_HOUR)
    // The rest are kept for the next hour, not used up.
    const [{ total }] = await db
      .from('mailbox_prekeys')
      .where('mailbox_id', box.id)
      .count('* as total')
    assert.equal(Number(total), 5)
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

  test('watch streams opened all at once still stop at the per-IP cap (L-F)', async ({
    assert,
    cleanup,
  }) => {
    // A slow lookup leaves room for the others to arrive meanwhile.
    const readable = MailboxService.readable
    MailboxService.readable = async (boxes) => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return readable.call(MailboxService, boxes)
    }
    cleanup(() => {
      MailboxService.readable = readable
    })
    const url = `http://${env.get('HOST')}:${env.get('PORT')}/m/mailbox/watch`
    const abort = new AbortController()
    const boxes = [{ id: newId(), read: newToken() }]
    const responses = await Promise.all(
      Array.from({ length: 60 }, () =>
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ boxes }),
          signal: abort.signal,
        })
      )
    )
    const open = responses.filter((r) => r.status === 200).length
    abort.abort()
    assert.isAtMost(open, 30)
    assert.equal(responses.filter((r) => r.status === 429).length, 60 - open)

    // Every slot comes back once the streams close.
    await new Promise((resolve) => setTimeout(resolve, 200))
    const again = new AbortController()
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boxes }),
      signal: again.signal,
    })
    assert.equal(response.status, 200)
    again.abort()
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

  test('only invitations and the daily pass count are tied to an account (M-B)', async ({
    assert,
  }) => {
    const tied: string[] = []
    for (const table of [
      'mailboxes',
      'mailbox_messages',
      'mailbox_prekeys',
      'mailbox_pushes',
      'chat_boards',
      'chat_board_entries',
      'vaults',
      'vault_items',
      'vault_blobs',
      'blobs',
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
    assert.deepEqual(tied, ['pass_allowances.user_id', 'chat_invitations.recipient_device_id'])
  })
})

test.group('Anonymous passes', (group) => {
  group.each.setup(resetDatabase)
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

  test('the pass key can be checked without an account (L-I)', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const mine = await bodyOf(call(client, ada, null, 'get', '/door/pass-key'))
    const everyones = await anon('door/pass-key', {})
    assert.equal(everyones.status, 200)
    assert.deepEqual(everyones.body, mine)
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
  group.each.setup(resetDatabase)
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

  test('a busy board takes passes, and never more than its limit (L-E)', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 12)
    const board = { id: newId(), token: newToken() }
    await anon('board/create', { ...board, pass: passes[0] })
    const fill = (count: number) =>
      db
        .table('chat_board_entries')
        .multiInsert(
          Array.from({ length: count }, () => ({ board_id: board.id, ref: newId(), body: 'x' }))
        )
    const total = async () => {
      const [row] = await db
        .from('chat_board_entries')
        .where('board_id', board.id)
        .count('* as total')
      return Number(row.total)
    }

    await fill(FREE_BOARD_ENTRIES)
    const free = await anon('board/post', { ...board, ref: newId(), body: 'b' })
    assert.deepEqual([free.status, free.body.error], [402, 'pass_needed'])
    const ref = newId()
    const paid = await anon('board/post', { ...board, ref, body: 'b', pass: passes[1] })
    assert.equal(paid.status, 200)
    // A retry of the same entry costs nothing more.
    const again = await anon('board/post', { ...board, ref, body: 'b' })
    assert.equal(again.status, 200)
    assert.equal(await total(), FREE_BOARD_ENTRIES + 1)

    // Ten posts sent together, one place left: exactly one goes in.
    await fill(300 - (await total()) - 1)
    const results = await Promise.all(
      passes.slice(2).map((pass) => anon('board/post', { ...board, ref: newId(), body: 'b', pass }))
    )
    assert.lengthOf(
      results.filter((r) => r.status === 200),
      1
    )
    assert.equal(await total(), 300)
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

  test('an image costs a pass, and only its token fetches it', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const blob = { id: newId(), token: newToken() }
    const put = (pass: Pass) => anon('blob/put', { ...blob, pass, body: 'c2VhbGVk', days: 30 })

    assert.equal(await statusOf(put(passes[0])), 200)
    const again = await anon('blob/put', {
      id: newId(),
      token: newToken(),
      pass: passes[0],
      body: 'x',
      days: 1,
    })
    assert.equal(again.status, 402) // the pass is spent
    assert.equal(await statusOf(put(passes[0])), 409) // and the id taken

    const fetched = await anon('blob/get', blob)
    assert.deepEqual(fetched.body, { body: 'c2VhbGVk' })
    assert.equal(await statusOf(anon('blob/get', { id: blob.id, token: newToken() })), 404)

    const tooBig = await anon('blob/put', {
      ...blob,
      pass: passes[0],
      body: 'a'.repeat(8_600_001),
      days: 1,
    })
    assert.oneOf(tooBig.status, [413, 422])
  })

  test('each network may store only so much a day', async ({ client, assert, cleanup }) => {
    cleanup(overrideConfig('chatter.storage.dailyBytesPerNetwork', 3000))
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 2)
    const put = (pass: Pass) =>
      anon('blob/put', { id: newId(), token: newToken(), pass, body: 'a'.repeat(1500), days: 1 })

    assert.equal(await statusOf(put(passes[0])), 200)
    const over = await put(passes[1])
    assert.equal(over.status, 429)
    assert.deepEqual(over.body, { error: 'storage_quota' })
  })

  test("a refused upload doesn't count against the day's storage", async ({
    client,
    assert,
    cleanup,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 2)
    const upload = (pass: Pass) => ({
      id: newId(),
      token: newToken(),
      pass,
      body: 'a'.repeat(1500),
      days: 1,
    })
    const put = (pass: Pass) => anon('blob/put', upload(pass))
    // Room for two of these uploads, not three.
    const size = Buffer.byteLength(JSON.stringify(upload(passes[0])))
    cleanup(overrideConfig('chatter.storage.dailyBytesPerNetwork', Math.floor(size * 2.5)))

    assert.equal(await statusOf(put(passes[0])), 200)
    // The same pass again is refused, and stores nothing.
    assert.notInclude([200, 429], await statusOf(put(passes[0])))
    assert.equal(await statusOf(put(passes[1])), 200)
  })

  test('nothing new is stored while the disk is nearly full', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.storage.minFreeBytes', Number.MAX_SAFE_INTEGER))
    StorageGuard.recheck()
    cleanup(() => StorageGuard.recheck())
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)

    const refused = await anon('blob/put', {
      id: newId(),
      token: newToken(),
      pass: passes[0],
      body: 'c2VhbGVk',
      days: 1,
    })
    assert.equal(refused.status, 507)
    assert.deepEqual(refused.body, { error: 'storage_full' })
  })

  test('a vault keeps each image once and counts it towards its size', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const vault = { id: newId(), token: newToken() }
    await anon('vault/create', { ...vault, pass: passes[0] })
    const key = newToken()
    const bytes = async () => {
      const row = await db.from('vaults').where('id', vault.id).first()
      return row.bytes
    }

    await anon('vault/blob/put', { ...vault, key, body: 'first' })
    await anon('vault/blob/put', { ...vault, key, body: 'second' }) // another browser
    assert.deepEqual(await bodyOf(anon('vault/blob/get', { ...vault, key })), { body: 'first' })
    assert.equal(await bytes(), 'first'.length)
    // Never part of a sync.
    const synced = await bodyOf(anon('vault/read', { ...vault, after: 0 }))
    assert.deepEqual(synced.items, [])

    const outsider = await anon('vault/blob/get', { id: vault.id, token: newToken(), key })
    assert.equal(outsider.status, 404)

    await anon('vault/blob/remove', { ...vault, keys: [key] })
    assert.deepEqual(await bodyOf(anon('vault/blob/get', { ...vault, key })), { body: null })
    assert.equal(await bytes(), 0)

    await db
      .from('vaults')
      .where('id', vault.id)
      .update({ bytes: MAX_VAULT_BYTES - 3 })
    const full = await anon('vault/blob/put', { ...vault, key, body: 'more' })
    assert.equal(full.status, 413)
  })

  test('a video costs one pass for all its parts, and only its token adds them', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const { passes } = await getPasses(client, ada, 1)
    const blob = { id: newId(), token: newToken() }
    const put = await anon('blob/put', {
      ...blob,
      pass: passes[0],
      body: 'cG9zdGVy',
      days: 30,
      parts: 3,
    })
    assert.equal(put.status, 200)

    // The rest need no pass, only the token.
    assert.equal(await statusOf(anon('blob/part', { ...blob, idx: 1, body: 'b25l' })), 200)
    assert.equal(await statusOf(anon('blob/part', { ...blob, idx: 2, body: 'dHdv' })), 200)
    // Sent again (a retry): the first copy stays.
    assert.equal(await statusOf(anon('blob/part', { ...blob, idx: 1, body: 'b3RoZXI' })), 200)
    // Not past the parts it said it has, nor with someone else's token.
    assert.equal(await statusOf(anon('blob/part', { ...blob, idx: 3, body: 'eA' })), 422)
    const stranger = { id: blob.id, token: newToken(), idx: 1, body: 'eA' }
    assert.equal(await statusOf(anon('blob/part', stranger)), 404)
    assert.equal(await statusOf(anon('blob/part', { ...stranger, id: newId() })), 404)
    // Too many parts to start with.
    const tooMany = await anon('blob/put', {
      id: newId(),
      token: newToken(),
      pass: passes[0],
      body: 'eA',
      days: 1,
      parts: MAX_VIDEO_PARTS + 1,
    })
    assert.equal(tooMany.status, 422)

    assert.deepEqual(await bodyOf(anon('blob/get', blob)), { body: 'cG9zdGVy' })
    assert.deepEqual(await bodyOf(anon('blob/get', { ...blob, idx: 0 })), { body: 'cG9zdGVy' })
    assert.deepEqual(await bodyOf(anon('blob/get', { ...blob, idx: 1 })), { body: 'b25l' })
    assert.deepEqual(await bodyOf(anon('blob/get', { ...blob, idx: 2 })), { body: 'dHdv' })
    assert.equal(await statusOf(anon('blob/get', { ...blob, idx: 3 })), 404)
    const wrongToken = { id: blob.id, token: newToken(), idx: 1 }
    assert.equal(await statusOf(anon('blob/get', wrongToken)), 404)

    // The parts expire with the video.
    await db.from('blobs').where('id', blob.id).update({ expires_on: '2020-01-01' })
    await db.from('blob_parts').where('blob_id', blob.id).update({ expires_on: '2020-01-01' })
    await pruneExpired()
    assert.lengthOf(await db.from('blob_parts'), 0)
    assert.equal(await statusOf(anon('blob/get', { ...blob, idx: 1 })), 404)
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
    await db
      .table('blobs')
      .insert({ id: newId(), token_hash: 'x', body: 'old', expires_on: '2020-01-01' })
    await pruneExpired()
    assert.lengthOf(await db.from('blobs'), 0)
    const left = await db.from('mailbox_messages')
    assert.deepEqual(
      left.map((m) => m.mailbox_id),
      [kept.id]
    )
  })
})

test.group('Front door', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('decoys use as many browsers as a real account does', async ({ client, assert }) => {
    assert.equal(await E2eeService.decoyDeviceCount(), 1)
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const device = await TestDevice.create(client, grace)
    const row = await db.from('e2ee_devices').where('public_id', device.deviceId).first()
    for (const n of [2, 3]) {
      await db
        .table('e2ee_devices')
        .insert({ ...row, id: undefined, public_id: `${row.public_id}${n}` })
    }
    assert.equal(await E2eeService.decoyDeviceCount(), 3)
  })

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
    // A decoy has as many browsers as some real account; compare one of each.
    assert.equal(shape(real.body.bundles[0]), shape(decoy.body.bundles[0]))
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

  test('turning cards off stops every card handed out before (L-G)', async ({ client, assert }) => {
    const ada = await User.create({ email: 'ada@example.com', fullName: 'Ada' })
    const grace = await User.create({ email: 'grace@example.com', fullName: 'Grace' })
    const device = await TestDevice.create(client, grace)
    const { card: old } = await bodyOf(call(client, grace, null, 'get', '/door/card'))
    // One from before cards had versions: just the padded id.
    const legacy = encryption.encrypt(String(grace.id).padStart(12, '0'), {
      purpose: 'contact-card',
    })
    const { passes } = await getPasses(client, ada, 4)
    const reaches = async (card: string, pass: Pass) => {
      const found = await anon('door/lookup', { pass, card })
      assert.equal(found.status, 200)
      return found.body.bundles[0].deviceId === device.deviceId
    }
    assert.isTrue(await reaches(legacy, passes[0]))

    const off = await call(client, grace, null, 'post', '/door/cards/off')
    assert.deepEqual(off.body(), { cardVersion: 1 })
    const { card: fresh } = await bodyOf(call(client, grace, null, 'get', '/door/card'))
    assert.isFalse(await reaches(old, passes[1]))
    assert.isFalse(await reaches(legacy, passes[2]))
    assert.isTrue(await reaches(fresh, passes[3]))
    const waiting = await bodyOf(device.call(client, 'get', '/door/invitations'))
    assert.equal(waiting.cardVersion, 1)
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
