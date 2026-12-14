/** Anonymous passes, browser side (see app/services/pass_service.ts). */
import { RSABSSA } from '@cloudflare/blindrsa-ts'
import { fromB64, randomBytes, toB64 } from '../e2ee/bytes.js'

export type Pass = { keyId: string; message: string; signature: string }

export type SignedIn = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<T>
type Anonymous = <T>(operation: string, body: object) => Promise<T>
type PassKey = { keyId: string; spki: string }

/**
 * Passes are anonymous only if everyone is given the same key: a key made
 * for one account would mark every pass it signs as theirs. So the key we're
 * given signed in must match the one the server gives anyone, without an
 * account. Two in a row may differ when the key changes; three can't.
 */
export class PassKeyMismatch extends Error {
  name = 'PassKeyMismatch'
  constructor() {
    super("The server gave this account a different pass key than everyone else's.")
  }
}

async function checkedKey(signedIn: SignedIn, anonymous?: Anonymous): Promise<PassKey> {
  for (let attempt = 0; ; attempt++) {
    const mine = await signedIn<PassKey>('GET', '/door/pass-key')
    if (!anonymous) return mine
    const everyones = await anonymous<PassKey>('door/pass-key', {})
    if (mine.keyId === everyones.keyId && mine.spki === everyones.spki) return mine
    if (attempt === 1) throw new PassKeyMismatch()
  }
}

/**
 * Has `count` new passes signed without showing them to the server. With
 * `anonymous`, first checks that the key is the one everyone gets.
 */
export async function fetchPasses(
  signedIn: SignedIn,
  count: number,
  anonymous?: Anonymous
): Promise<Pass[]> {
  const suite = RSABSSA.SHA384.PSS.Randomized()
  const { keyId, spki } = await checkedKey(signedIn, anonymous)
  const key = await globalThis.crypto.subtle.importKey(
    'spki',
    fromB64(spki),
    { name: 'RSA-PSS', hash: 'SHA-384' },
    true,
    ['verify']
  )
  const blanks: { message: Uint8Array; blindedMsg: Uint8Array; inv: Uint8Array }[] = []
  for (let i = 0; i < count; i++) {
    const message = suite.prepare(randomBytes(32))
    blanks.push({ message, ...(await suite.blind(key, message)) })
  }
  const { signatures } = await signedIn<{ signatures: string[] }>('POST', '/door/passes', {
    keyId,
    blinded: blanks.map((b) => toB64(b.blindedMsg)),
  })
  const passes: Pass[] = []
  for (const [i, { message, inv }] of blanks.entries()) {
    // Also checks the signature, so a bad one can't be used to tag us.
    const signature = await suite.finalize(key, message, fromB64(signatures[i]), inv)
    passes.push({ keyId, message: toB64(message), signature: toB64(signature) })
  }
  return passes
}
