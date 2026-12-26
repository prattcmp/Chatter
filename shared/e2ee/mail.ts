/**
 * Mail kept on the server so that only its owner's devices can read it.
 *
 *   history key (every unlocked browser has it, see backup.ts)
 *     └─ HKDF → mail key pair: X25519 + ML-KEM-1024
 *          public half   given to the server, signed by the account's identity
 *          private half  derived again on each device, never sent anywhere
 *
 * The server seals mail as it files it:
 *
 *   batch key  = HKDF(X25519(ephemeral, public) ‖ ML-KEM secret), a new one
 *                every few minutes, kept only in memory. What a device needs
 *                to work it out (`sealed`) is stored with each message.
 *   item key   = HKDF(batch key, the item's random salt): one per message and
 *                one per file.
 *   each part  = AES-256-GCM under the item key, with the part's name as
 *                associated data.
 *
 * One item key opens one message or one file and nothing else. So when the
 * server has to read a message again (to send a draft, say), a device hands it
 * that key alone (ItemKeys below).
 *
 * This protects what's stored. Whoever seals knows the text at that moment,
 * and nothing here proves who sealed it: anyone with the public key can.
 */
import {
  type Bytes,
  concat,
  fromB64,
  fromB64Len,
  fromUtf8,
  lp,
  randomBytes,
  toB64,
  utf8,
} from './bytes.js'
import { type HybridSig, signHybrid, verifyHybrid } from './hybrid_sig.js'
import type { IdentitySecrets, PublicIdentity } from './keys.js'
import {
  DecryptError,
  ED25519_PUB_LEN,
  GCM_IV_LEN,
  MLDSA_PUB_LEN,
  MLKEM1024,
  MLKEM_CT_LEN,
  MLKEM_EK_LEN,
  MLKEM_SEED_LEN,
  X25519,
  X25519_LEN,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  hmacSha256,
  sha256Hash,
} from './primitives.js'

const LABEL = 'Chatter-v1/mail'
const ZEROS = new Uint8Array(32)
const SALT_LEN = 16

/** base64url: X25519 and ML-KEM-1024 public keys. */
export type MailPublicKey = { x: string; pq: string }

export type MailKeys = {
  id: string
  public: MailPublicKey
  xSecret: Bytes
  pqSecret: Bytes
  /** For `deviceHash`. */
  hashKey: Bytes
}

/** Short name of a public key: says which key pair something was sealed to. */
export function mailKeyId(key: MailPublicKey) {
  const { x, pq } = keyBytes(key)
  return toB64(sha256Hash(lp(utf8(`${LABEL}/id`), x, pq)).slice(0, 16))
}

/** Throws if either half isn't a public key's length. */
function keyBytes(key: MailPublicKey) {
  return {
    x: fromB64Len(key.x, X25519_LEN, 'mail key'),
    pq: fromB64Len(key.pq, MLKEM_EK_LEN, 'mail key'),
  }
}

/** The account's mail key pair: the same on each of its devices. */
export function deriveMailKeys(historyKey: Uint8Array): MailKeys {
  const seed = hkdf(historyKey, ZEROS, `${LABEL}/keys`, X25519_LEN + MLKEM_SEED_LEN)
  const xSecret = seed.slice(0, X25519_LEN)
  const pq = MLKEM1024.fromSeed(seed.slice(X25519_LEN))
  seed.fill(0)
  const key = { x: toB64(X25519.publicKeyOf(xSecret)), pq: toB64(pq.publicKey) }
  const hashKey = hkdf(historyKey, ZEROS, `${LABEL}/hash`, 32)
  return { id: mailKeyId(key), public: key, xSecret, pqSecret: pq.secretKey, hashKey }
}

/**
 * What this person's devices name a Message-ID or a conversation by, so the
 * server can tell that two are the same without knowing what they are. Unlike
 * the server's own hashes (MailSeal.hash), it can't check a guess either.
 */
export const deviceHash = (hashKey: Uint8Array, value: string) =>
  `h:${toB64(hmacSha256(hashKey, utf8(value)))}`

/* -------------------------------- Signature ------------------------------- */

const keyMessage = (userId: string, key: MailPublicKey) => {
  const { x, pq } = keyBytes(key)
  return lp(utf8(`${LABEL}/public-key`), utf8(userId), x, pq)
}

/** Proves the key is the account's: a borrowed session alone can't swap it for another. */
export function signMailKey(secrets: IdentitySecrets, userId: string, key: MailPublicKey) {
  return signHybrid(
    { edSecret: secrets.sigSecret, pqSeed: secrets.pqSeed },
    keyMessage(userId, key)
  )
}

export function verifyMailKey(
  identity: PublicIdentity,
  userId: string,
  key: MailPublicKey,
  sig: HybridSig
) {
  try {
    const verifier = {
      ed: fromB64Len(identity.sig, ED25519_PUB_LEN, 'identity key'),
      pq: fromB64Len(identity.pq, MLDSA_PUB_LEN, 'identity key'),
    }
    return verifyHybrid(verifier, keyMessage(userId, key), sig)
  } catch {
    return false
  }
}

/* -------------------------------- Batch keys ------------------------------ */

export type BatchKey = { key: Bytes; sealed: string }

function batchKey(dh: Bytes, pqSecret: Bytes, info: Uint8Array) {
  const material = concat(dh, pqSecret)
  try {
    return hkdf(material, ZEROS, info, 32)
  } finally {
    material.fill(0)
    dh.fill(0)
    pqSecret.fill(0)
  }
}

const batchInfo = (key: MailPublicKey, ephemeral: Uint8Array, ciphertext: Uint8Array) => {
  const { x, pq } = keyBytes(key)
  return lp(utf8(`${LABEL}/batch`), x, pq, ephemeral, ciphertext)
}

/** A new key to seal with, and what lets the owner's devices work it out (`sealed`). */
export function newBatchKey(key: MailPublicKey): BatchKey {
  const { x, pq } = keyBytes(key)
  const ephemeral = X25519.generate()
  const { ciphertext, sharedSecret } = MLKEM1024.encapsulate(pq)
  const dh = X25519.dh(ephemeral.secretKey, x)
  ephemeral.secretKey.fill(0)
  return {
    key: batchKey(dh, sharedSecret, batchInfo(key, ephemeral.publicKey, ciphertext)),
    sealed: [mailKeyId(key), toB64(ephemeral.publicKey), toB64(ciphertext)].join('.'),
  }
}

/** Which key pair a `sealed` is for. */
export const batchKeyOwner = (sealed: string) => sealed.split('.', 1)[0]

/** Works a batch key out again, on a device. */
export function openBatchKey(keys: MailKeys, sealed: string): Bytes {
  const [id, x, pq] = sealed.split('.')
  if (id !== keys.id) throw new DecryptError('Sealed for another key')
  const ephemeral = fromB64Len(x ?? '', X25519_LEN, 'mail key')
  const ciphertext = fromB64Len(pq ?? '', MLKEM_CT_LEN, 'mail key')
  return batchKey(
    X25519.dh(keys.xSecret, ephemeral),
    MLKEM1024.decapsulate(ciphertext, keys.pqSecret),
    batchInfo(keys.public, ephemeral, ciphertext)
  )
}

/* ---------------------------------- Items --------------------------------- */

/** What a message or a file is sealed with, as stored beside it. */
export type Seal = { key: string; salt: string }

export const newSalt = () => toB64(randomBytes(SALT_LEN))

export const itemKey = (batch: Uint8Array, salt: string) =>
  hkdf(batch, fromB64Len(salt, SALT_LEN, 'salt'), `${LABEL}/item`, 32)

/** `head`: what lists show. `text`: the plain text. `body`: the rest. `meta`, `file`: a file. */
export type Part = 'head' | 'text' | 'body' | 'meta' | 'file'

const partAd = (part: Part) => lp(utf8(`${LABEL}/part`), utf8(part))

/** IV ‖ ciphertext. */
export async function sealBytes(key: Uint8Array, part: Part, plaintext: Uint8Array) {
  const iv = randomBytes(GCM_IV_LEN)
  return concat(iv, await aesGcmEncrypt(key, iv, plaintext, partAd(part)))
}

export function openBytes(key: Uint8Array, part: Part, sealed: Uint8Array) {
  return aesGcmDecrypt(
    key,
    sealed.subarray(0, GCM_IV_LEN),
    sealed.subarray(GCM_IV_LEN),
    partAd(part)
  )
}

export async function sealJson(key: Uint8Array, part: Part, value: unknown) {
  return toB64(await sealBytes(key, part, utf8(JSON.stringify(value))))
}

export async function openJson<T>(key: Uint8Array, part: Part, sealed: string) {
  return JSON.parse(fromUtf8(await openBytes(key, part, fromB64(sealed)))) as T
}

/* ------------------------------ What's sealed ----------------------------- */

type Address = { name: string; address: string }

/** What lists show, and who it's between. */
export type SealedHead = {
  from: Address | null
  to: Address[]
  cc: Address[]
  bcc: Address[]
  subject: string
  snippet: string
}

export type SealedText = { text: string }

/** Everything else a message says. */
export type SealedBody = {
  html: string | null
  replyTo: Address[]
  messageId: string | null
  inReplyTo: string | null
  references: string | null
  listUnsubscribe: string | null
  listUnsubscribePost: boolean
}

export type SealedMeta = { filename: string; contentType: string; contentId: string | null }

/**
 * The keys to one message and to some of its files (base64url, files by id),
 * sent along when the server must read it once.
 */
export type ItemKeys = { message: string; files?: Record<string, string> }
