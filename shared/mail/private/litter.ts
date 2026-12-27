/**
 * Blobs that nothing in the vault names any more. They're written down before
 * they're deleted, so one that's forgotten halfway (the app was closed, or
 * offline) is deleted later, by whichever device gets to it.
 */
import type { MailVault } from '../vault/vault.js'
import { randomBytes, toB64 } from '../../e2ee/bytes.js'

/** "litter/<random>" */
type Litter = { blobs: string[] }

const AT_ONCE = 200

/** A name nothing else has. */
export const newName = (kind: string) => `${kind}/${toB64(randomBytes(18))}`

/** To delete, once what named them is gone from the server too. */
export function discard(vault: MailVault, blobs: string[]) {
  for (let at = 0; at < blobs.length; at += AT_ONCE) {
    vault.set(newName('litter'), { blobs: blobs.slice(at, at + AT_ONCE) } satisfies Litter)
  }
}

/** Deletes what was written down, by this device or another. */
export async function sweep(vault: MailVault) {
  const all = [...vault.all<Litter>('litter')]
  if (!all.length) return
  // Whatever named them goes first: a message never names a blob that's gone.
  await vault.flush()
  for (const [name, { blobs }] of all) {
    await vault.dropBlobs(blobs)
    vault.set(name, null)
  }
  await vault.flush()
}
