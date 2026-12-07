import { generateKeyPairSync, verify } from 'node:crypto'
import { test } from '@japa/runner'
import { NEW_MESSAGE, apnsJwt } from '#services/push_service'

test.group('PushService', () => {
  test('a notification says only that a message arrived', ({ assert }) => {
    assert.deepEqual(NEW_MESSAGE, {
      aps: { alert: { title: 'Chatter', body: 'New message' }, sound: 'default' },
    })
  })

  test('the APNs provider token is a valid ES256 JWT', ({ assert }) => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const jwt = apnsJwt('TEAM123456', 'KEY1234567', privateKey, 1_800_000_000)
    const [header, claims, signature] = jwt.split('.')

    const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString())
    assert.deepEqual(decode(header), { alg: 'ES256', kid: 'KEY1234567' })
    assert.deepEqual(decode(claims), { iss: 'TEAM123456', iat: 1_800_000_000 })
    // 64 raw bytes (r||s), as JWS requires, and it verifies.
    const raw = Buffer.from(signature, 'base64url')
    assert.equal(raw.length, 64)
    assert.isTrue(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        raw
      )
    )
  })
})
