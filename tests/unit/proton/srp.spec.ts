import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import {
  SrpServer,
  generateProofs,
  hashPassword,
  mailboxPassword,
  verifiedModulus,
} from '#proton/srp'

/** Made with github.com/ProtonMail/go-srp (see the fixture's generator in the PR). */
const vectors = JSON.parse(
  readFileSync(new URL('../../fixtures/proton_srp_vectors.json', import.meta.url), 'utf8')
) as {
  hashes: Record<string, string>
  mailboxPassword: string
  verifier: string
  serverEphemeral: string
  clientSecretSource: string
  clientEphemeral: string
  clientProof: string
  serverProof: string
}

export const SIGNED_MODULUS = `-----BEGIN PGP SIGNED MESSAGE-----
Hash: SHA256

W2z5HBi8RvsfYzZTS7qBaUxxPhsfHJFZpu3Kd6s1JafNrCCH9rfvPLrfuqocxWPgWDH2R8neK7PkNvjxto9TStuY5z7jAzWRvFWN9cQhAKkdWgy0JY6ywVn22+HFpF4cYesHrqFIKUPDMSSIlWjBVmEJZ/MusD44ZT29xcPrOqeZvwtCffKtGAIjLYPZIEbZKnDM1Dm3q2K/xS5h+xdhjnndhsrkwm9U9oyA2wxzSXFL+pdfj2fOdRwuR5nW0J2NFrq3kJjkRmpO/Genq1UW+TEknIWAb6VzJJJA244K/H8cnSx2+nSNZO3bbo6Ys228ruV9A8m6DhxmS+bihN3ttQ==
-----BEGIN PGP SIGNATURE-----
Version: ProtonMail
Comment: https://protonmail.com

wl4EARYIABAFAlwB1j0JEDUFhcTpUY8mAAD8CgEAnsFnF4cF0uSHKkXa1GIa
GO86yMV4zDZEZcDSJo0fgr8A/AlupGN9EdHlsrZLmTA1vhIx+rOgxdEff28N
kvNM7qIK
=q6vu
-----END PGP SIGNATURE-----`

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))
const SALT = bytes('yKlc5/CvObfoiw==')

test.group('Proton SRP', () => {
  test('accepts the modulus only with Proton’s signature and nothing after it', async ({
    assert,
  }) => {
    const modulus = await verifiedModulus(SIGNED_MODULUS)
    assert.equal(modulus.length, 256)
    const tampered = SIGNED_MODULUS.replace('W2z5', 'W2z6')
    await assert.rejects(() => verifiedModulus(tampered))
    await assert.rejects(() => verifiedModulus(`${SIGNED_MODULUS}\nmore`), /extra data/)
  })

  test('hashes passwords like go-srp for every auth version', async ({ assert }) => {
    const modulus = await verifiedModulus(SIGNED_MODULUS)
    for (const version of [0, 1, 2, 3, 4]) {
      const hashed = hashPassword(version, 'abc123 ä', 'Jakub.QA', SALT, modulus)
      assert.equal(b64(hashed), vectors.hashes[String(version)], `version ${version}`)
    }
  }).timeout(10_000)

  test('hashes the mailbox password like go-srp', ({ assert }) => {
    assert.equal(
      mailboxPassword('mailbox pw ✓', bytes('6Lg0JGXX7m0P0VkkqWvAqQ==')),
      vectors.mailboxPassword
    )
  })

  test('makes the same proofs as go-srp from the same secret', async ({ assert }) => {
    const modulus = await verifiedModulus(SIGNED_MODULUS)
    const hashed = hashPassword(4, 'abc123 ä', 'Jakub.QA', SALT, modulus)
    // Go's rand.Int read these bytes big-endian.
    const secret = BigInt(`0x${Buffer.from(vectors.clientSecretSource, 'base64').toString('hex')}`)
    const proofs = generateProofs(modulus, bytes(vectors.serverEphemeral), hashed, secret)
    assert.equal(b64(proofs.clientEphemeral), vectors.clientEphemeral)
    assert.equal(b64(proofs.clientProof), vectors.clientProof)
    assert.equal(b64(proofs.expectedServerProof), vectors.serverProof)
  }).timeout(10_000)

  test('the test server agrees with the client, and refuses a wrong password', async ({
    assert,
  }) => {
    const modulus = await verifiedModulus(SIGNED_MODULUS)
    const verifier = SrpServer.verifier('abc123 ä', SALT, modulus)
    assert.equal(b64(verifier), vectors.verifier)

    const server = new SrpServer(modulus, verifier)
    const right = generateProofs(
      modulus,
      server.ephemeral,
      hashPassword(4, 'abc123 ä', 'x', SALT, modulus)
    )
    assert.equal(
      b64(server.verify(right.clientEphemeral, right.clientProof)!),
      b64(right.expectedServerProof)
    )

    const other = new SrpServer(modulus, verifier)
    const wrong = generateProofs(
      modulus,
      other.ephemeral,
      hashPassword(4, 'abc124 ä', 'x', SALT, modulus)
    )
    assert.isNull(other.verify(wrong.clientEphemeral, wrong.clientProof))
  }).timeout(10_000)
})
