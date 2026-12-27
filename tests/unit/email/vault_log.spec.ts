import { randomBytes } from 'node:crypto'
import { test } from '@japa/runner'
import { FileLog, type LogFile, LogStore } from '#shared/mail/vault/log_store'
import { mailVaultKeys } from '#shared/mail/vault/seal'
import type { Row } from '#shared/mail/vault/vault'

const keys = mailVaultKeys(randomBytes(32))
const row = (n: number, value: unknown = { n }) =>
  ({ id: `id-${n}`, name: `message/${n}`, value, version: 1, seq: n }) as unknown as Row

/** A file in memory. */
function disk() {
  const state = { bytes: null as Uint8Array | null }
  const file: LogFile = {
    read: async () => state.bytes,
    append: async (bytes) =>
      void (state.bytes = Buffer.concat([state.bytes ?? [], bytes].map(Buffer.from))),
    write: async (bytes) => void (state.bytes = bytes),
  }
  return { state, open: (by = keys) => new LogStore(by, new FileLog(file)) }
}

test.group('An engine’s own copy of the vault, in a file', () => {
  test('has what was saved last, and nothing readable', async ({ assert }) => {
    const { state, open } = disk()
    const store = open()
    assert.isNull(await store.load())
    await store.save([row(1), row(2)], 2, 100)
    await store.save([row(2, { n: 'changed' })], 3, 200)
    const kept = (await open().load())!
    assert.deepEqual([kept.seq, kept.syncedAt], [3, 200])
    assert.sameDeepMembers(kept.rows, [row(1), row(2, { n: 'changed' })])
    assert.notInclude(Buffer.from(state.bytes!).toString('latin1'), 'message')
  })

  test('cut short while it was written: what came before counts, and it goes on from there', async ({
    assert,
  }) => {
    const { state, open } = disk()
    const store = open()
    await store.save([row(1)], 1, 100)
    const whole = state.bytes!.length
    // Many rows are several pieces: how far it got counts only with the last.
    const many = Array.from({ length: 1200 }, (_, i) => row(i + 2))
    await store.save(many, 1201, 200)
    state.bytes = state.bytes!.slice(0, whole + Math.floor((state.bytes!.length - whole) / 2))
    const kept = (await open().load())!
    assert.equal(kept.seq, 1)
    assert.isBelow(kept.rows.length, 1201)
    const again = open()
    await again.load()
    await again.save([row(5000)], 1300, 300)
    assert.equal((await open().load())!.seq, 1300)
  })

  test('another vault’s, or anything else: it starts over', async ({ assert }) => {
    const { state, open } = disk()
    await open().save([row(1)], 1, 100)
    assert.isNull(await open(mailVaultKeys(randomBytes(32))).load())
    assert.isNull(state.bytes)
    state.bytes = Buffer.from('something else entirely')
    assert.isNull(await open().load())
  })

  test('doesn’t grow with every change', async ({ assert }) => {
    const { state, open } = disk()
    const store = open()
    for (let i = 0; i < 1300; i++) await store.save([row(i % 3, { i })], i, i)
    assert.isBelow(state.bytes!.length, 1100 * 300)
    const kept = (await open().load())!
    assert.lengthOf(kept.rows, 3)
    assert.equal(kept.seq, 1299)
  }).timeout(20_000)
})
