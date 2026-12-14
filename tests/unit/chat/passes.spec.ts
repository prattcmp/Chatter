import { test } from '@japa/runner'
import { PassKeyMismatch, fetchPasses, type SignedIn } from '#shared/chat/passes'

const KEY = { keyId: 'k1', spki: 'everyone' }

test.group('Passes / the key is the one everyone gets (L-I)', () => {
  test('a key made for this account alone is refused before anything is signed', async ({
    assert,
  }) => {
    const asked: string[] = []
    const signedIn = (async (method: string, path: string) => {
      asked.push(`${method} ${path}`)
      return { keyId: 'k1', spki: 'just-for-you' }
    }) as SignedIn
    const anonymous = async <T>() => KEY as T

    await assert.rejects(() => fetchPasses(signedIn, 3, anonymous), PassKeyMismatch)
    // Asked once more (the key may have just changed), and never for passes.
    assert.deepEqual(asked, ['GET /door/pass-key', 'GET /door/pass-key'])
  })

  test('a key that changed between the two looks is checked again', async ({ assert }) => {
    let calls = 0
    const signedIn = (async () => {
      calls++
      return calls === 1 ? { keyId: 'k0', spki: 'old' } : KEY
    }) as SignedIn
    const anonymous = async <T>() => KEY as T
    // Past the check, it goes on to use the key (not a real one here).
    const error = await fetchPasses(signedIn, 1, anonymous).catch((e: unknown) => e)
    assert.notInstanceOf(error, PassKeyMismatch)
    assert.equal(calls, 2)
  })
})
