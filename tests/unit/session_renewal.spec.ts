import { test } from '@japa/runner'
import { SESSION_FRESH_MS, sessionRenewal } from '#shared/session_renewal'

/** A request that ends when the test says so. */
function pending() {
  let settle = { resolve: () => {}, reject: () => {} }
  const promise = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject: () => reject(new Error('offline')) }
  })
  return { promise, ...settle }
}

test.group('Bringing a lapsed session back', () => {
  test('after a while one request goes first and the others wait for it', async ({ assert }) => {
    let clock = 0
    let request = pending()
    let renewals = 0
    const renewal = sessionRenewal(
      () => {
        renewals++
        return request.promise
      },
      () => clock
    )
    const sent: number[] = []
    const due = [1, 2, 3].map((n) => renewal.ready().then(() => sent.push(n)))
    await new Promise(setImmediate)
    assert.deepEqual([renewals, sent], [1, []])

    renewal.replied()
    request.resolve()
    await Promise.all(due)
    assert.deepEqual(sent, [1, 2, 3])

    // Fresh: straight on, until it may have lapsed again.
    clock += SESSION_FRESH_MS - 1
    await renewal.ready()
    assert.equal(renewals, 1)
    clock += 1
    request = pending()
    const later = renewal.ready()
    assert.equal(renewals, 2)
    request.resolve()
    await later
  })

  test('when that request fails, the others still go', async ({ assert }) => {
    const request = pending()
    const renewal = sessionRenewal(() => request.promise)
    const due = Promise.all([renewal.ready(), renewal.ready()])
    request.reject()
    assert.lengthOf(await due, 2)
  })

  test('a request can be the first one itself', async ({ assert }) => {
    const renewal = sessionRenewal(() => assert.fail('asked twice') as never)
    const request = pending()
    const leading = renewal.lead(() => request.promise)
    assert.isNotNull(leading)
    assert.isNull(renewal.lead(() => request.promise))
    const waiting = renewal.ready()
    renewal.replied()
    request.resolve()
    await Promise.all([leading, waiting])
    assert.isNull(renewal.lead(() => request.promise))
  })
})
