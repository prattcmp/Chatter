/**
 * How a person's Private mail is kept on the Chatter server: as pieces that
 * mean nothing to it. Their devices put them in a vault of their own
 * (VaultService, the kind chats use too) and take them out again.
 *
 * What the server gets is an id, made with a key it doesn't have, and
 * AES-256-GCM output of a rounded size. An id isn't a hash of anything the
 * server could guess (a Message-ID, an address, what a message says): without
 * the key, a right guess looks like a wrong one.
 *
 * The keys come from the account's history key, which every unlocked device
 * has. So all of them find the same vault, and nothing new has to be shared.
 */
import { type Bytes, concat, fromUtf8, lp, randomBytes, toB64, utf8 } from '../../e2ee/bytes.js'
import {
  GCM_IV_LEN,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  hmacSha256,
} from '../../e2ee/primitives.js'
import { ascii, base64, fromBase64 } from '../device/host.js'

const LABEL = 'Chatter-v1/mail-vault'

/** `id` and `token` open the vault on the server. The rest never leaves the person's devices. */
export type MailVaultKeys = {
  id: string
  token: string
  /** Makes the ids of the pieces. */
  names: Bytes
  /** Seals them. */
  seal: Bytes
}

/** As text, to hand to an app's mail engine. */
export type MailVaultKeysText = { id: string; token: string; names: string; seal: string }

export function mailVaultKeys(historyKey: Uint8Array): MailVaultKeys {
  const part = (name: string, length: number) =>
    hkdf(historyKey, new Uint8Array(32), `${LABEL}/${name}`, length)
  return {
    id: toB64(part('id', 16)),
    token: toB64(part('token', 32)),
    names: part('names', 32),
    seal: part('seal', 32),
  }
}

export const keysToText = ({ id, token, names, seal }: MailVaultKeys): MailVaultKeysText => ({
  id,
  token,
  names: toB64(names),
  seal: toB64(seal),
})

export const keysFromText = ({ id, token, names, seal }: MailVaultKeysText): MailVaultKeys => ({
  id,
  token,
  names: unb64(names),
  seal: unb64(seal),
})

/** What the server calls a piece. */
export const pieceId = (keys: MailVaultKeys, name: string) =>
  toB64(hmacSha256(keys.names, utf8(name)))

/** From here up: the server's own numbers, and this computer's, are far below. */
const FIRST_NUMBER = 2 ** 52

/** The number the Email tab knows a piece by, the same on every device. */
export function numberOf(id: string) {
  const bytes = unb64(id.slice(0, 12))
  let number = 0
  // 52 bits.
  for (let i = 0; i < 6; i++) number = number * 256 + bytes[i]
  return FIRST_NUMBER + number * 16 + (bytes[6] >> 4)
}

export const isVaultNumber = (number: number) => number >= FIRST_NUMBER

/* ---------------------------------- Sizes --------------------------------- */

/** Nothing is smaller than this, so a deleted message looks like a short one. */
const SMALLEST = 1024

/**
 * The size a piece is filled up to: one of four between each power of two and
 * the next. The server can tell about how long something is, not how long.
 */
export function paddedSize(length: number) {
  // One more, for the mark that says where the filling starts.
  const least = Math.max(SMALLEST, length + 1)
  const step = 2 ** Math.max(0, Math.floor(Math.log2(least)) - 2)
  return Math.ceil(least / step) * step
}

function pad(bytes: Uint8Array) {
  const out = new Uint8Array(paddedSize(bytes.length))
  out.set(bytes)
  out[bytes.length] = 0x80
  return out
}

function unpad(padded: Uint8Array) {
  let end = padded.length - 1
  while (end >= 0 && padded[end] === 0) end--
  if (end < 0 || padded[end] !== 0x80) throw new Error('Not a piece of this vault')
  return padded.slice(0, end)
}

/* --------------------------------- Sealing -------------------------------- */

export const b64 = (bytes: Uint8Array) =>
  base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const unb64 = (text: string) => fromBase64(ascii(text)) as Bytes

/** `kind` and `id` are sealed in: the server can't pass one piece off as another. */
const about = (kind: 'item' | 'blob' | 'local', id: string) => lp(utf8(LABEL), utf8(kind), utf8(id))

/** IV ‖ ciphertext. The IV is random: one key seals far fewer pieces than would make two alike. */
export async function sealPiece(
  keys: MailVaultKeys,
  kind: 'item' | 'blob' | 'local',
  id: string,
  bytes: Uint8Array
) {
  const iv = randomBytes(GCM_IV_LEN)
  return concat(iv, await aesGcmEncrypt(keys.seal, iv, pad(bytes), about(kind, id)))
}

export async function openPiece(
  keys: MailVaultKeys,
  kind: 'item' | 'blob' | 'local',
  id: string,
  sealed: Uint8Array
) {
  const iv = sealed.subarray(0, GCM_IV_LEN)
  return unpad(await aesGcmDecrypt(keys.seal, iv, sealed.subarray(GCM_IV_LEN), about(kind, id)))
}

export async function sealItem(keys: MailVaultKeys, id: string, value: unknown) {
  return b64(await sealPiece(keys, 'item', id, utf8(JSON.stringify(value))))
}

export async function openItem<T>(keys: MailVaultKeys, id: string, sealed: string) {
  return JSON.parse(fromUtf8(await openPiece(keys, 'item', id, unb64(sealed)))) as T
}
