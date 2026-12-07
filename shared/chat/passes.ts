/** Anonymous passes, browser side (see app/services/pass_service.ts). */
import { RSABSSA } from '@cloudflare/blindrsa-ts'
import { fromB64, randomBytes, toB64 } from '../e2ee/bytes.js'

export type Pass = { keyId: string; message: string; signature: string }

export type SignedIn = <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<T>

/** Has `count` new passes signed without showing them to the server. */
export async function fetchPasses(signedIn: SignedIn, count: number): Promise<Pass[]> {
  const suite = RSABSSA.SHA384.PSS.Randomized()
  const { keyId, spki } = await signedIn<{ keyId: string; spki: string }>('GET', '/door/pass-key')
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
