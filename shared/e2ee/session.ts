/**
 * Per-peer-device session bookkeeping on top of PQXDH + the hybrid ratchet.
 *
 * A peer device can have more than one session with us (both sides may
 * start one at the same moment). Incoming messages name their session
 * (`sid`), so any of them decrypts; for sending we pick deterministically
 * (smallest sid), so both sides converge on the same one. Sessions we
 * started keep attaching their PQXDH `init` until the peer answers.
 */
import { type Bytes, fromB64, toB64, utf8, fromUtf8 } from './bytes.js'
import {
  type DeviceBundle,
  type DeviceSecrets,
  type IdentityKeys,
  type PublicIdentity,
  sameIdentity,
  verifyBundle,
} from './keys.js'
import { type InitMessage, initiate, respond } from './pqxdh.js'
import { ProtocolError } from './primitives.js'
import {
  type RatchetState,
  decodeHeader,
  initInitiator,
  initResponder,
  ratchetDecrypt,
  ratchetEncrypt,
} from './ratchet.js'

export const MAX_SESSIONS_PER_DEVICE = 4
/** Session ids of first messages already opened, kept per peer device. */
export const MAX_SEEN_SESSIONS = 256

export type Envelope = { v: 1; init?: InitMessage; header: string; body: string }

export type SessionEntry = {
  state: RatchetState
  init: InitMessage | null
  confirmed: boolean
  lastUsed: number
}

export type PeerRecord = {
  deviceId: string
  identity: PublicIdentity
  sessions: SessionEntry[]
  /**
   * Ids of sessions this peer started that we've opened, newest first, so
   * an old first message sent again can't start its session a second time.
   * Missing on records saved before it existed.
   */
  seen?: string[]
}

export type LocalDevice = {
  identity: IdentityKeys
  deviceId: string
  secrets: DeviceSecrets
}

/** What a decrypted message carries (inside the ciphertext). */
export type MessagePayload = {
  v: 1
  type: 'text'
  conversationId: string
  clientMessageId: string
  sentAt: string
  body: string
}

export function encodePayload(payload: MessagePayload) {
  return utf8(JSON.stringify(payload))
}

export function decodePayload(bytes: Uint8Array): MessagePayload {
  const value = JSON.parse(fromUtf8(bytes))
  if (
    value?.v !== 1 ||
    value.type !== 'text' ||
    typeof value.conversationId !== 'string' ||
    typeof value.clientMessageId !== 'string' ||
    typeof value.sentAt !== 'string' ||
    typeof value.body !== 'string'
  ) {
    throw new ProtocolError('Malformed message payload')
  }
  return value
}

/**
 * Both sides hold the same set of session ids after a simultaneous start,
 * so "smallest sid" picks the same session on both ends immediately.
 * Unconfirmed sessions still attach their init, so the peer can always
 * open them.
 */
function pickSendingSession(record: PeerRecord | null) {
  if (!record?.sessions.length) return null
  return record.sessions.reduce((a, b) => (toB64(a.state.sid) < toB64(b.state.sid) ? a : b))
}

function upsert(record: PeerRecord, entry: SessionEntry): PeerRecord {
  const sid = toB64(entry.state.sid)
  const others = record.sessions.filter((s) => toB64(s.state.sid) !== sid)
  const sessions = [entry, ...others]
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .slice(0, MAX_SESSIONS_PER_DEVICE)
  return { ...record, sessions }
}

/**
 * Encrypts for one peer device. If there's no usable session, `bundle`
 * (fetched from the server) is verified, checked against `pinned` if the
 * identity is pinned, and used to start one.
 */
export async function sealFor(
  self: LocalDevice,
  record: PeerRecord | null,
  bundle: DeviceBundle | null,
  plaintext: Uint8Array,
  options: { pinned?: PublicIdentity; now?: number } = {}
): Promise<{ record: PeerRecord; envelope: Envelope }> {
  const now = options.now ?? Date.now()
  let current = record
  let entry = pickSendingSession(current)

  if (!entry) {
    if (!bundle) throw new ProtocolError('No session and no bundle for this device')
    const verified = verifyBundle(bundle, options.pinned)
    const secret = initiate(self, verified)
    entry = {
      state: initInitiator(secret.sk, secret.sid, secret.ad, verified.spk.pub),
      init: secret.init,
      confirmed: false,
      lastUsed: now,
    }
    current = { deviceId: bundle.deviceId, identity: bundle.identity, sessions: [] }
  }

  const { state, message } = await ratchetEncrypt(entry.state, plaintext)
  const envelope: Envelope = { v: 1, header: message.header, body: message.body }
  if (entry.init) envelope.init = entry.init

  return {
    record: upsert(current!, { ...entry, state, lastUsed: now }),
    envelope,
  }
}

/** The session an envelope belongs to, as base64 (for replay checks). */
export function sessionIdOf(envelope: Envelope) {
  return toB64(decodeHeader(fromB64(envelope.header)).sid)
}

/**
 * Decrypts one envelope from a peer device. `expectedIdentity` is who the
 * server says the sender is (or our pinned copy); a mismatch is rejected
 * before anything is committed. Returns the one-time prekeys to delete
 * when this envelope created a new session.
 */
export async function openFrom(
  self: LocalDevice,
  record: PeerRecord | null,
  envelope: Envelope,
  options: { expectedIdentity?: PublicIdentity; now?: number } = {}
): Promise<{
  record: PeerRecord
  plaintext: Bytes
  consumed?: { opkId?: number; pqOpkId?: number }
}> {
  if (
    envelope?.v !== 1 ||
    typeof envelope.header !== 'string' ||
    typeof envelope.body !== 'string'
  ) {
    throw new ProtocolError('Malformed envelope')
  }
  const now = options.now ?? Date.now()
  const sid = toB64(decodeHeader(fromB64(envelope.header)).sid)
  const existing = record?.sessions.find((s) => toB64(s.state.sid) === sid)

  if (existing) {
    const { state, plaintext } = await ratchetDecrypt(existing.state, envelope)
    return {
      record: upsert(record!, { state, init: null, confirmed: true, lastUsed: now }),
      plaintext,
    }
  }

  if (!envelope.init) throw new ProtocolError('No session for this message')
  if (record?.seen?.includes(sid)) throw new ProtocolError('This message was already opened')
  const init = envelope.init
  if (options.expectedIdentity && !sameIdentity(options.expectedIdentity, init.identity)) {
    throw new ProtocolError('Sender identity does not match')
  }
  if (record && record.deviceId !== init.deviceId) throw new ProtocolError('Device mismatch')

  const secret = respond(self, init)
  const fresh = initResponder(secret.sk, secret.sid, secret.ad, secret.spk)
  if (toB64(fresh.sid) !== sid) throw new ProtocolError('Session id mismatch')

  const { state, plaintext } = await ratchetDecrypt(fresh, envelope)
  // A new identity for the same device id means the peer reset: old sessions go.
  const same = record && sameIdentity(record.identity, init.identity)
  const base: PeerRecord = same
    ? record
    : { deviceId: init.deviceId, identity: init.identity, sessions: [] }
  const seen = [sid, ...(record?.seen ?? [])].slice(0, MAX_SEEN_SESSIONS)
  return {
    record: upsert(
      { ...base, identity: init.identity, seen },
      { state, init: null, confirmed: true, lastUsed: now }
    ),
    plaintext,
    consumed: secret.consumed,
  }
}
