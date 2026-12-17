import { test } from '@japa/runner'
import { PassKeyMismatch, fetchPasses, type SignedIn } from '#shared/chat/passes'

const KEY = { keyId: 'k1', spki: 'everyone' }
const anonymous = async <T>() => KEY as T

test.group('Passes / the key is the one everyone gets (L-I)', () => {
  test('a key for this account alone is refused unsigned; a changed one is rechecked', async ({
    assert,
  }) => {
    const asked: string[] = []
    const justForYou = (async (method: string, path: string) => {
      asked.push(`${method} ${path}`)
      return { keyId: 'k1', spki: 'just-for-you' }
    }) as SignedIn
    await assert.rejects(() => fetchPasses(justForYou, 3, anonymous), PassKeyMismatch)
    // Asked once more (the key may have just changed), and never for passes.
    assert.deepEqual(asked, ['GET /door/pass-key', 'GET /door/pass-key'])

    let calls = 0
    const changed = (async () => {
      calls++
      return calls === 1 ? { keyId: 'k0', spki: 'old' } : KEY
    }) as SignedIn
    // Past the check, it goes on to use the key (not a real one here).
    const error = await fetchPasses(changed, 1, anonymous).catch((e: unknown) => e)
    assert.notInstanceOf(error, PassKeyMismatch)
    assert.equal(calls, 2)
  })
})
