/**
 * What the members of an anonymous chat say to each other, and how they
 * prove who they are to each other without the server knowing.
 *
 *   chat secret   32 random bytes, only ever inside invitations. The chat's
 *                 id and its board's id, token and key all come from it.
 *   chat identity one per person per chat, derived from their account keys
 *                 and the chat id: their browsers all get the same one, and
 *                 nobody else can connect it to their other chats.
 *   charter       the members, signed by whoever started the chat. Each
 *                 invited member is a hash of a join key that only their
 *                 invitation contains.
 *   board entries "join" ties a member to their chat identity, signed with
 *                 their join key. "box" adds or removes one of their
 *                 browsers' mailboxes, signed with their chat identity.
 */
import {
  type Bytes,
  concat,
  fromB64,
  fromUtf8,
  lp,
  randomBytes,
  toB64,
  utf8,
} from '../e2ee/bytes.js'
import { type HybridSig, signHybrid, verifyHybrid } from '../e2ee/hybrid_sig.js'
import {
  type IdentityKeys,
  type IdentitySecrets,
  type PublicIdentity,
  decodeIdentity,
  identityBytes,
  identityFromSecrets,
  sameIdentity,
  signWithIdentity,
  verifyIdentity,
  verifyWithIdentity,
} from '../e2ee/keys.js'
import {
  Ed25519,
  GCM_IV_LEN,
  MLDSA87,
  ProtocolError,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  sha256Hash,
} from '../e2ee/primitives.js'
import { pad, unpad } from '../e2ee/padding.js'
import type { AddressClaim } from './address_proof.js'

const label = (purpose: string) => utf8(`Chatter-chat-v1/${purpose}`)
const derive = (secret: Uint8Array, purpose: string, length: number) =>
  hkdf(secret, new Uint8Array(32), label(purpose), length)

/** Most people in one chat besides whoever started it. */
export const MAX_INVITED = 20
export const MAX_NAME_LENGTH = 50
/** Most mailboxes (browsers) one member may list. */
export const MAX_BOXES_PER_MEMBER = 10

const MINUTE = 60
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How long a sender can keep a message, in seconds. Months are 30 days. */
export const RETENTION_SECONDS = [
  MINUTE,
  HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  3 * DAY,
  7 * DAY,
  30 * DAY,
  90 * DAY,
  180 * DAY,
  365 * DAY,
]
const MAX_RETENTION = 365 * DAY

/** Seconds until a message disappears, counted from sending. Null: never. */
export type Retention = number | null

export const newRef = () => toB64(randomBytes(16))

/* ------------------------------- Chat secret ------------------------------ */

export type ChatKeys = { chatId: string; boardId: string; boardToken: string; boardKey: Bytes }

export const newChatSecret = () => randomBytes(32)

export function chatKeys(secret: Uint8Array): ChatKeys {
  if (secret.length !== 32) throw new ProtocolError('Invalid chat secret')
  return {
    chatId: toB64(derive(secret, 'chat-id', 16)),
    boardId: toB64(derive(secret, 'board-id', 16)),
    boardToken: toB64(derive(secret, 'board-token', 32)),
    boardKey: derive(secret, 'board-key', 32),
  }
}

/**
 * For notifying the phone behind a mailbox. Every member can work it out;
 * the server only gets it if the mailbox's owner turns notifications on.
 */
export const ringKey = (secret: Uint8Array, boxId: string) =>
  toB64(derive(secret, `ring/${boxId}`, 32))

/**
 * Sent with a message (`ref`) that should notify. Different every time, so
 * without the key it looks like the random one that goes with everything else.
 */
export const ringFor = (key: string, ref: string) =>
  toB64(derive(fromB64(key), `ring-message/${ref}`, 32))

/** This person's identity in one chat. */
export function chatIdentity(account: IdentitySecrets, chatId: string): IdentityKeys {
  const root = derive(
    concat(account.sigSecret, account.dhSecret, account.pqSeed),
    'identity-root',
    32
  )
  const seeds = hkdf(root, new Uint8Array(32), lp(label('identity'), utf8(chatId)), 96)
  root.fill(0)
  return identityFromSecrets({
    sigSecret: seeds.slice(0, 32),
    dhSecret: seeds.slice(32, 64),
    pqSeed: seeds.slice(64, 96),
  })
}

/* --------------------------------- Vault ---------------------------------- */

export type VaultKeys = { id: string; token: string; key: Bytes }

/** Where this person's browsers keep their shared, encrypted state. */
export function vaultKeys(account: IdentitySecrets): VaultKeys {
  const secret = concat(account.sigSecret, account.dhSecret, account.pqSeed)
  return {
    id: toB64(derive(secret, 'vault-id', 16)),
    token: toB64(derive(secret, 'vault-token', 32)),
    key: derive(secret, 'vault-key', 32),
  }
}

/* --------------------------------- Sealing -------------------------------- */

/** Padded AES-256-GCM with a fresh key per item, tied to `context`. */
export async function sealItem(key: Uint8Array, context: string, value: unknown) {
  const salt = randomBytes(32)
  const ad = lp(label('item'), utf8(context))
  const okm = hkdf(key, salt, ad, 32 + GCM_IV_LEN)
  const plaintext = pad(utf8(JSON.stringify(value)))
  return toB64(concat(salt, await aesGcmEncrypt(okm.slice(0, 32), okm.slice(32), plaintext, ad)))
}

export async function openItem<T>(key: Uint8Array, context: string, sealed: string): Promise<T> {
  const bytes = fromB64(sealed)
  const ad = lp(label('item'), utf8(context))
  const okm = hkdf(key, bytes.slice(0, 32), ad, 32 + GCM_IV_LEN)
  const padded = await aesGcmDecrypt(okm.slice(0, 32), okm.slice(32), bytes.slice(32), ad)
  return JSON.parse(fromUtf8(unpad(padded))) as T
}

/* --------------------------------- Charter -------------------------------- */

/** The private half of an invited member's place in the chat. */
export type JoinKey = { ed: string; pq: string }

export type Charter = {
  creator: { memberId: string; identity: PublicIdentity }
  /** Everyone invited: their id, and a hash of their join key. */
  invited: { memberId: string; joinHash: string }[]
  sig: HybridSig
}

const joinSigner = (key: JoinKey) => ({ edSecret: fromB64(key.ed), pqSeed: fromB64(key.pq) })

function joinPublic(key: JoinKey) {
  const { edSecret, pqSeed } = joinSigner(key)
  return { ed: Ed25519.publicKeyOf(edSecret), pq: MLDSA87.generate(pqSeed).publicKey }
}

const joinHash = (pub: { ed: Uint8Array; pq: Uint8Array }) =>
  toB64(sha256Hash(lp(label('join-key'), pub.ed, pub.pq)))

function charterMessage(chatId: string, charter: Omit<Charter, 'sig'>) {
  return lp(
    label('charter'),
    utf8(chatId),
    utf8(charter.creator.memberId),
    identityBytes(charter.creator.identity),
    ...charter.invited.flatMap((m) => [utf8(m.memberId), utf8(m.joinHash)])
  )
}

export function createCharter(chatId: string, self: IdentityKeys, invitedCount: number) {
  const invitees = Array.from({ length: invitedCount }, () => ({
    memberId: newRef(),
    joinKey: { ed: toB64(randomBytes(32)), pq: toB64(randomBytes(32)) } as JoinKey,
  }))
  const unsigned = {
    creator: { memberId: newRef(), identity: self.public },
    invited: invitees.map(({ memberId, joinKey }) => ({
      memberId,
      joinHash: joinHash(joinPublic(joinKey)),
    })),
  }
  const sig = signWithIdentity(self.secrets, charterMessage(chatId, unsigned))
  return { charter: { ...unsigned, sig } as Charter, invitees }
}

/** Throws unless `creator` (who the invitation came from) signed it for this chat. */
export function verifyCharter(chatId: string, charter: Charter, creator: PublicIdentity) {
  if (!sameIdentity(charter.creator.identity, creator)) throw new ProtocolError('Wrong creator')
  const ids = [charter.creator.memberId, ...charter.invited.map((m) => m.memberId)]
  if (!charter.invited.length || charter.invited.length > MAX_INVITED) {
    throw new ProtocolError('Invalid member count')
  }
  if (new Set(ids).size !== ids.length) throw new ProtocolError('Duplicate member')
  const identity = verifyIdentity(charter.creator.identity)
  if (!verifyWithIdentity(identity, charterMessage(chatId, charter), charter.sig)) {
    throw new ProtocolError('Charter signature is invalid')
  }
}

/* ------------------------------ Board entries ----------------------------- */

/** How to reach one browser of a member. */
export type Box = { id: string; send: string }

export type JoinEntry = {
  type: 'join'
  memberId: string
  identity: PublicIdentity
  joinPub: { ed: string; pq: string }
  sig: HybridSig
}

export type BoxEntry = {
  type: 'box'
  memberId: string
  box: Box
  removed: boolean
  sig: HybridSig
}

export type BoardEntry = JoinEntry | BoxEntry

const joinMessage = (chatId: string, memberId: string, identity: PublicIdentity) =>
  lp(label('join'), utf8(chatId), utf8(memberId), identityBytes(identity))

const boxMessage = (chatId: string, entry: Omit<BoxEntry, 'sig'>) =>
  lp(
    label('box'),
    utf8(chatId),
    utf8(entry.memberId),
    utf8(entry.box.id),
    utf8(entry.box.send),
    new Uint8Array([entry.removed ? 1 : 0])
  )

export function joinEntry(
  chatId: string,
  memberId: string,
  self: PublicIdentity,
  joinKey: JoinKey
): JoinEntry {
  const pub = joinPublic(joinKey)
  return {
    type: 'join',
    memberId,
    identity: self,
    joinPub: { ed: toB64(pub.ed), pq: toB64(pub.pq) },
    sig: signHybrid(joinSigner(joinKey), joinMessage(chatId, memberId, self)),
  }
}

export function boxEntry(
  chatId: string,
  memberId: string,
  self: IdentitySecrets,
  box: Box,
  removed = false
): BoxEntry {
  const unsigned = { type: 'box' as const, memberId, box, removed }
  return { ...unsigned, sig: signWithIdentity(self, boxMessage(chatId, unsigned)) }
}

/** A member as far as the entries seen so far prove. */
export type Member = {
  memberId: string
  /** Null until they join. Never changes after that. */
  identity: PublicIdentity | null
  boxes: Box[]
  /** Removed for good: a replayed "add" can't bring one back. */
  removed: string[]
}

export function membersOf(charter: Charter): Member[] {
  return [
    { ...charter.creator, boxes: [], removed: [] },
    ...charter.invited.map(({ memberId }) => ({
      memberId,
      identity: null,
      boxes: [],
      removed: [],
    })),
  ]
}

/**
 * Applies one board entry. Anyone in the chat can write to its board, so an
 * entry that doesn't prove itself changes nothing. Returns whether it did.
 */
export function applyEntry(
  chatId: string,
  charter: Charter,
  members: Member[],
  entry: BoardEntry
): boolean {
  const member = members.find((m) => m.memberId === entry?.memberId)
  if (!member) return false
  try {
    if (entry.type === 'join') {
      if (member.identity) return false
      const place = charter.invited.find((m) => m.memberId === member.memberId)
      const pub = { ed: fromB64(entry.joinPub.ed), pq: fromB64(entry.joinPub.pq) }
      if (!place || joinHash(pub) !== place.joinHash) return false
      verifyIdentity(entry.identity)
      const message = joinMessage(chatId, member.memberId, entry.identity)
      if (!verifyHybrid(pub, message, entry.sig)) return false
      member.identity = entry.identity
      return true
    }
    if (entry.type !== 'box' || !member.identity) return false
    const { box, removed } = entry
    if (member.removed.includes(box.id)) return false
    const known = member.boxes.some((b) => b.id === box.id)
    if (!removed && (known || member.boxes.length >= MAX_BOXES_PER_MEMBER)) return false
    const message = boxMessage(chatId, entry)
    if (!verifyWithIdentity(decodeIdentity(member.identity), message, entry.sig)) return false
    if (removed) {
      member.boxes = member.boxes.filter((b) => b.id !== box.id)
      member.removed.push(box.id)
    } else {
      member.boxes.push({ id: box.id, send: box.send })
    }
    return true
  } catch {
    return false // malformed
  }
}

/* --------------------------------- Messages ------------------------------- */

/**
 * A name people chose, safe to show: one line, no invisible or
 * direction-changing characters (they can disguise one name as another).
 */
export function cleanName(name: unknown): string {
  if (typeof name !== 'string') return ''
  const visible = name
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, '')
    .trim()
  return [...visible].slice(0, MAX_NAME_LENGTH).join('').trim()
}

export type ChatPayload = {
  v: 1
  /**
   * 'name' announces a new name; 'sync' asks for messages we missed;
   * 'delete' erases the sender's own text whose ref is in `body`.
   */
  type: 'text' | 'name' | 'sync' | 'delete'
  chatId: string
  /** Unique per message, and the same however often it's sent. */
  ref: string
  sentAt: string
  /** Empty in a text that was deleted or expired (see `isGone`). */
  body: string
  /** Chosen by the sender, for texts. Nobody can change it afterwards. */
  ttl: Retention
  /** The sender's name in this chat, on every message. */
  name: string
  /** Lets the reader invite them again. Only with their account name. */
  card: string | null
}

export type Invitation = {
  v: 1
  type: 'invite'
  secret: string
  charter: Charter
  /** The reader's own place in the chat. */
  memberId: string
  joinKey: JoinKey
  /** The sender's browser, so the reader can answer before reading the board. */
  box: BoxEntry
  messages: ChatPayload[]
  /** The sender's verified addresses, for the reader's allowlist. Optional. */
  sender?: AddressClaim
}

const isRef = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value)

/** When a message disappears (ms), or null if it stays. */
export const expiresAt = ({ sentAt, ttl }: Pick<ChatPayload, 'sentAt' | 'ttl'>) =>
  ttl ? Date.parse(sentAt) + ttl * 1000 : null

/** Deleted or expired: never shown or sent, even before it's been erased. */
export function isGone(payload: ChatPayload) {
  if (payload.type !== 'text') return false
  const expiry = expiresAt(payload)
  return !payload.body || (expiry !== null && expiry <= Date.now())
}

export function checkPayload(value: any, chatId: string): ChatPayload {
  const ttl = value?.type === 'text' ? (value.ttl ?? null) : null
  const valid =
    value?.v === 1 &&
    ['text', 'name', 'sync', 'delete'].includes(value.type) &&
    value.chatId === chatId &&
    isRef(value.ref) &&
    typeof value.sentAt === 'string' &&
    !Number.isNaN(Date.parse(value.sentAt)) &&
    typeof value.body === 'string' &&
    (value.type !== 'delete' || isRef(value.body)) &&
    // Not only the choices above, so adding one doesn't break older browsers.
    (ttl === null || (Number.isInteger(ttl) && ttl > 0 && ttl <= MAX_RETENTION)) &&
    (value.card === null || (typeof value.card === 'string' && value.card.length <= 512))
  if (!valid) throw new ProtocolError('Malformed message')
  const { type, ref, sentAt, body, card } = value
  return { v: 1, type, chatId, ref, sentAt, body, ttl, name: cleanName(value.name), card }
}

/** Opens an invitation from `sender`, checking every part belongs together. */
export function checkInvitation(value: any, sender: PublicIdentity) {
  if (value?.v !== 1 || value.type !== 'invite' || !Array.isArray(value.messages)) {
    throw new ProtocolError('Malformed invitation')
  }
  const invitation = value as Invitation
  const keys = chatKeys(fromB64(invitation.secret))
  verifyCharter(keys.chatId, invitation.charter, sender)
  const place = invitation.charter.invited.find((m) => m.memberId === invitation.memberId)
  if (!place || joinHash(joinPublic(invitation.joinKey)) !== place.joinHash) {
    throw new ProtocolError('Invalid place in the chat')
  }
  const members = membersOf(invitation.charter)
  if (
    invitation.box.memberId !== invitation.charter.creator.memberId ||
    !applyEntry(keys.chatId, invitation.charter, members, invitation.box)
  ) {
    throw new ProtocolError('Invalid sender mailbox')
  }
  const messages = invitation.messages.map((m) => checkPayload(m, keys.chatId))
  return { invitation, keys, members, messages }
}
