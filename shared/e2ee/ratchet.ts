/**
 * Hybrid Double Ratchet: Signal's Double Ratchet with an ML-KEM-1024
 * ratchet folded into every DH ratchet step.
 *
 * Each header carries the sender's current X25519 ratchet key (`dh`), its
 * current ML-KEM encapsulation key (`kemEk`), and a ciphertext (`kemCt`)
 * encapsulated to the *peer's* latest encapsulation key. Each root step is
 *
 *   RK', CK = HKDF(salt = RK, ikm = lp(DH_out, KEM_ss))
 *
 * so after any compromise, security comes back at the next round trip
 * against both classical and quantum attackers (post-compromise security),
 * matching the goal of Signal's 2025 "Triple Ratchet" (SPQR).
 *
 * All functions are pure: they return a new state and never mutate the
 * input, so a message that fails to authenticate leaves the session intact.
 */
import { type Bytes, concat, equal, fromB64, lp, toB64, u32 } from './bytes.js'
import { pad, unpad } from './padding.js'
import { SID_LEN } from './pqxdh.js'
import {
  GCM_IV_LEN,
  type KeyPair,
  MLKEM1024,
  MLKEM_CT_LEN,
  MLKEM_EK_LEN,
  ProtocolError,
  X25519,
  X25519_LEN,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  hmacSha256,
} from './primitives.js'

const VERSION = 1
/** Most message keys we'll derive to skip ahead in one chain. */
export const MAX_SKIP = 1000
/** Most skipped keys kept per session (oldest are dropped first). */
export const MAX_STORED_SKIPPED = 2000

export type RatchetState = {
  sid: Bytes
  ad: Bytes
  rk: Bytes
  dhs: KeyPair
  dhr: Bytes | null
  /** Our current ML-KEM key pair (advertised in our headers). */
  kemS: KeyPair | null
  /** The peer's latest ML-KEM encapsulation key. */
  kemR: Bytes | null
  /** Ciphertext for the peer, sent with every message of our current chain. */
  kemCt: Bytes | null
  cks: Bytes | null
  ckr: Bytes | null
  ns: number
  nr: number
  pn: number
  skipped: { dh: string; n: number; mk: Bytes }[]
}

/**
 * `kemEk` and `kemCt` are only sent on the first message of a chain
 * (`n === 0`): the receiver uses them once, to start the chain, and every
 * later message of the chain derives from the same chain key.
 */
export type Header = {
  sid: Bytes
  dh: Bytes
  kemEk: Bytes | null
  kemCt: Bytes | null
  pn: number
  n: number
}

function kdfRoot(rk: Uint8Array, dhOut: Uint8Array, kemSs: Uint8Array) {
  const okm = hkdf(lp(dhOut, kemSs), rk, 'Chatter-v1/ratchet', 64)
  return { rk: okm.slice(0, 32), ck: okm.slice(32) }
}

function kdfChain(ck: Uint8Array) {
  return { mk: hmacSha256(ck, new Uint8Array([1])), ck: hmacSha256(ck, new Uint8Array([2])) }
}

function messageKeys(mk: Uint8Array) {
  const okm = hkdf(mk, new Uint8Array(32), 'Chatter-v1/message', 32 + GCM_IV_LEN)
  return { key: okm.slice(0, 32), iv: okm.slice(32) }
}

/** Alice, right after PQXDH. `remoteSpk` is Bob's signed prekey. */
export function initInitiator(sk: Bytes, sid: Bytes, ad: Bytes, remoteSpk: Bytes): RatchetState {
  const dhs = X25519.generate()
  // The first chain's KEM contribution is already inside SK (PQXDH).
  const { rk, ck } = kdfRoot(sk, X25519.dh(dhs.secretKey, remoteSpk), new Uint8Array(0))
  return {
    sid,
    ad,
    rk,
    dhs,
    dhr: remoteSpk,
    kemS: MLKEM1024.generate(),
    kemR: null,
    kemCt: null,
    cks: ck,
    ckr: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: [],
  }
}

/** Bob, right after PQXDH. `spk` is his signed prekey pair. */
export function initResponder(sk: Bytes, sid: Bytes, ad: Bytes, spk: KeyPair): RatchetState {
  return {
    sid,
    ad,
    rk: sk,
    dhs: { publicKey: spk.publicKey.slice(), secretKey: spk.secretKey.slice() },
    dhr: null,
    kemS: null,
    kemR: null,
    kemCt: null,
    cks: null,
    ckr: null,
    ns: 0,
    nr: 0,
    pn: 0,
    skipped: [],
  }
}

export function encodeHeader(header: Header): Bytes {
  return concat(
    new Uint8Array([VERSION]),
    lp(
      header.sid,
      header.dh,
      header.kemEk ?? new Uint8Array(0),
      header.kemCt ?? new Uint8Array(0),
      u32(header.pn),
      u32(header.n)
    )
  )
}

function readLp(bytes: Uint8Array, count: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parts: Bytes[] = []
  let offset = 0
  for (let i = 0; i < count; i++) {
    if (offset + 4 > bytes.length) throw new ProtocolError('Truncated header')
    const length = view.getUint32(offset)
    offset += 4
    if (offset + length > bytes.length) throw new ProtocolError('Truncated header')
    parts.push(bytes.slice(offset, offset + length))
    offset += length
  }
  if (offset !== bytes.length) throw new ProtocolError('Trailing header bytes')
  return parts
}

export function decodeHeader(bytes: Uint8Array): Header {
  if (bytes[0] !== VERSION) throw new ProtocolError('Unsupported header version')
  const [sid, dh, kemEk, kemCt, pn, n] = readLp(bytes.subarray(1), 6)
  if (sid.length !== SID_LEN) throw new ProtocolError('Invalid session id')
  if (dh.length !== X25519_LEN) throw new ProtocolError('Invalid ratchet key')
  if (kemEk.length !== 0 && kemEk.length !== MLKEM_EK_LEN)
    throw new ProtocolError('Invalid KEM key')
  if (kemCt.length !== 0 && kemCt.length !== MLKEM_CT_LEN)
    throw new ProtocolError('Invalid KEM ciphertext')
  if (pn.length !== 4 || n.length !== 4) throw new ProtocolError('Invalid counters')
  const num = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, 4).getUint32(0)
  return {
    sid,
    dh,
    kemEk: kemEk.length ? kemEk : null,
    kemCt: kemCt.length ? kemCt : null,
    pn: num(pn),
    n: num(n),
  }
}

export type RatchetMessage = { header: string; body: string }

/**
 * A message from a new chain arrived before that chain's first message
 * (the only one carrying its ML-KEM data). Not a failure: hold the message
 * and try again once the earlier one has been processed.
 */
export class ChainStartMissingError extends ProtocolError {
  name = 'ChainStartMissingError'
  constructor() {
    super("This message's chain hasn't started yet")
  }
}

export async function ratchetEncrypt(
  state: RatchetState,
  plaintext: Uint8Array
): Promise<{ state: RatchetState; message: RatchetMessage }> {
  const next = structuredClone(state)
  if (!next.cks || !next.kemS) throw new ProtocolError('Session cannot send yet')

  const { mk, ck } = kdfChain(next.cks)
  next.cks = ck
  // ML-KEM data only on the chain's first message (see Header).
  const startsChain = next.ns === 0
  const header = encodeHeader({
    sid: next.sid,
    dh: next.dhs.publicKey,
    kemEk: startsChain ? next.kemS.publicKey : null,
    kemCt: startsChain ? next.kemCt : null,
    pn: next.pn,
    n: next.ns,
  })
  next.ns += 1

  const { key, iv } = messageKeys(mk)
  const body = await aesGcmEncrypt(key, iv, pad(plaintext), lp(next.ad, header))
  return { state: next, message: { header: toB64(header), body: toB64(body) } }
}

function skipMessageKeys(state: RatchetState, until: number) {
  if (!state.ckr) return
  if (until - state.nr > MAX_SKIP) throw new ProtocolError('Too many skipped messages')
  const dh = toB64(state.dhr!)
  while (state.nr < until) {
    const { mk, ck } = kdfChain(state.ckr)
    state.ckr = ck
    state.skipped.push({ dh, n: state.nr, mk })
    state.nr += 1
  }
  if (state.skipped.length > MAX_STORED_SKIPPED) {
    state.skipped.splice(0, state.skipped.length - MAX_STORED_SKIPPED)
  }
}

function dhRatchet(state: RatchetState, header: Header & { kemEk: Bytes }) {
  // A new chain must carry a KEM ciphertext iff we've advertised a KEM key.
  if (state.kemS ? !header.kemCt : header.kemCt) {
    throw new ProtocolError('Unexpected KEM ciphertext state')
  }
  const kemIn = header.kemCt
    ? MLKEM1024.decapsulate(header.kemCt, state.kemS!.secretKey)
    : new Uint8Array(0)

  state.pn = state.ns
  state.ns = 0
  state.nr = 0
  state.dhr = header.dh
  state.kemR = header.kemEk
  const recv = kdfRoot(state.rk, X25519.dh(state.dhs.secretKey, state.dhr), kemIn)
  state.rk = recv.rk
  state.ckr = recv.ck

  // Our next sending chain: fresh DH and KEM keys, encapsulating to theirs.
  state.dhs = X25519.generate()
  state.kemS = MLKEM1024.generate()
  const { ciphertext, sharedSecret } = MLKEM1024.encapsulate(state.kemR)
  state.kemCt = ciphertext
  const send = kdfRoot(state.rk, X25519.dh(state.dhs.secretKey, state.dhr), sharedSecret)
  state.rk = send.rk
  state.cks = send.ck
}

export async function ratchetDecrypt(
  state: RatchetState,
  message: RatchetMessage
): Promise<{ state: RatchetState; plaintext: Bytes }> {
  const headerBytes = fromB64(message.header)
  const header = decodeHeader(headerBytes)
  const body = fromB64(message.body)
  if (!equal(header.sid, state.sid)) throw new ProtocolError('Message is for another session')

  const next = structuredClone(state)
  const dhKey = toB64(header.dh)

  let mk: Bytes
  const skippedIndex = next.skipped.findIndex((s) => s.dh === dhKey && s.n === header.n)
  if (skippedIndex !== -1) {
    mk = next.skipped[skippedIndex].mk
    next.skipped.splice(skippedIndex, 1)
  } else {
    if (!next.dhr || !equal(header.dh, next.dhr)) {
      // A later message of a chain whose first message we haven't seen.
      // Nothing has changed yet; the caller can retry once it arrives.
      if (!header.kemEk) throw new ChainStartMissingError()
      skipMessageKeys(next, header.pn)
      dhRatchet(next, { ...header, kemEk: header.kemEk })
    }
    // Anything at or below nr on the current chain was already used (replay).
    if (header.n < next.nr) throw new ProtocolError('Duplicate or expired message')
    skipMessageKeys(next, header.n)
    const step = kdfChain(next.ckr!)
    next.ckr = step.ck
    next.nr += 1
    mk = step.mk
  }

  const { key, iv } = messageKeys(mk)
  const padded = await aesGcmDecrypt(key, iv, body, lp(next.ad, headerBytes))
  return { state: next, plaintext: unpad(padded) }
}
