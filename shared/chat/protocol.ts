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
 *                 "vouch" ties a member's chat identity to their account
 *                 identity, signed by both (only under an account name: a
 *                 chat name stays unlinkable). It lets one safety number
 *                 cover every chat with that account, and lets browsers
 *                 notice when a new chat's keys belong to someone else.
 *                 "peek" lists the key a mailbox's notification previews
 *                 are sealed to, signed with their chat identity.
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
  X25519,
  aesGcmDecrypt,
  aesGcmEncrypt,
  hkdf,
  sha256Hash,
} from '../e2ee/primitives.js'
import { pad, unpad } from '../e2ee/padding.js'
import type { AddressClaim } from './address_proof.js'
import { type LinkPreview, checkPreview } from './links.js'

const label = (purpose: string) => utf8(`Chatter-chat-v1/${purpose}`)
const derive = (secret: Uint8Array, purpose: string, length: number) =>
  hkdf(secret, new Uint8Array(32), label(purpose), length)

/** Most people in one chat besides whoever started it. */
export const MAX_INVITED = 20
export const MAX_NAME_LENGTH = 50
/** Most mailboxes (browsers) one member may list. */
export const MAX_BOXES_PER_MEMBER = 10
/**
 * Most boards one group can move through. Each needs someone gone, and a
 * group has at most MAX_INVITED people besides its creator, who can leave too.
 */
export const MAX_BOARDS = MAX_INVITED + 1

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
  return { chatId: toB64(derive(secret, 'chat-id', 16)), ...boardKeys(secret) }
}

export type BoardKeys = Omit<ChatKeys, 'chatId'>

/**
 * Where a board is and how to read it. A chat's first board comes from its
 * secret; a group gets a new board (with its own secret) whenever someone
 * leaves or is removed, so they can't read on (see the 'moved' control act).
 */
export function boardKeys(secret: Uint8Array): BoardKeys {
  if (secret.length !== 32) throw new ProtocolError('Invalid board secret')
  return {
    boardId: toB64(derive(secret, 'board-id', 16)),
    boardToken: toB64(derive(secret, 'board-token', 32)),
    boardKey: derive(secret, 'board-key', 32),
  }
}

/**
 * The secret of the board a group moves to with control entry `n`, made by
 * the member moving it. From their chat identity, so each of their browsers
 * makes the same one (trying again can't split the group over two boards),
 * and nobody else can work it out.
 */
export function nextBoardSecret(self: IdentitySecrets, chatId: string, n: number) {
  const root = concat(self.sigSecret, self.dhSecret, self.pqSeed)
  const secret = hkdf(root, new Uint8Array(32), lp(label('next-board'), utf8(chatId), u32(n)), 32)
  root.fill(0)
  return secret
}

/**
 * For notifying the phone behind a mailbox. Every member can work it out;
 * the server only gets it if the mailbox's owner turns notifications on.
 * `secret` is the secret of the board the mailbox was last listed on.
 */
export const ringKey = (secret: Uint8Array, boxId: string) =>
  toB64(derive(secret, `ring/${boxId}`, 32))

/**
 * Sent with a message (`ref`) that should notify. Different every time, so
 * without the key it looks like the random one that goes with everything else.
 */
export const ringFor = (key: string, ref: string) =>
  toB64(derive(fromB64(key), `ring-message/${ref}`, 32))

/* --------------------------------- Peeks ---------------------------------- */

/**
 * A notification's preview: who wrote and the start of what they wrote,
 * sealed so that only the phone behind the mailbox can open it (its iOS
 * notification extension does, NotificationService.swift).
 *
 * Each mailbox has its own X25519 peek key, listed on the board in a "peek"
 * entry. A peek is sealed to it with a new ephemeral key every time:
 *
 *   epk     ephemeral X25519 public key (32 bytes)
 *   info    lp("Chatter-chat-v1/peek", epk, recipient key, ref)
 *   okm     HKDF-SHA256(X25519(epk, key), salt 32 zero bytes, info, 44)
 *   peek    epk ‖ AES-256-GCM(okm[0..32], iv okm[32..44], plaintext, ad info)
 *
 * The plaintext is JSON `{m, t, r, s}` padded to PEEK_PLAINTEXT bytes, so
 * every peek is PEEK_BYTES long; ones that don't notify are random bytes of
 * the same length. The other members can't open a peek meant for someone
 * else, even with the chat secret.
 *
 * `s` is the sender's Ed25519 signature (their chat identity's) over
 * lp("Chatter-chat-v1/peek-sig", box id, ref, m, t, r): one member can't
 * make a preview look like it came from another, or move one to another
 * mailbox or message. There's no name in it: the phone shows the name it
 * knows the sender by, with the same guard against look-alikes as the app.
 */
export const PEEK_PLAINTEXT = 400
export const PEEK_BYTES = 32 + PEEK_PLAINTEXT + 16
/** Base64url without padding. */
export const PEEK_B64_LENGTH = Math.ceil((PEEK_BYTES * 4) / 3)
/** How much of a text a preview shows. */
export const PEEK_TEXT_LENGTH = 150

/** The sender (member id), the text, which message it was, and the signature. */
export type Peek = { m: string; t: string; r: string; s: string }
type PeekContent = Pick<Peek, 't' | 'r'>

export type PeekKeys = { secret: string; key: string }

export function newPeekKeys(): PeekKeys {
  const { publicKey, secretKey } = X25519.generate()
  return { secret: toB64(secretKey), key: toB64(publicKey) }
}

/** A peek that notifies nobody: indistinguishable from a real one without the key. */
export const randomPeek = () => toB64(randomBytes(PEEK_BYTES))

const peekInfo = (epk: Uint8Array, key: Uint8Array, ref: string) =>
  lp(label('peek'), epk, key, utf8(ref))

/** Cuts `text` to `length` characters, marking that it was cut. */
function cut(text: string, length: number) {
  const chars = [...text]
  return chars.length <= length
    ? text
    : `${chars
        .slice(0, length - 1)
        .join('')
        .trimEnd()}…`
}

/** Room for the text once the rest of the JSON (with a 22-character id, ref and a signature) is in. */
const PEEK_TEXT_BYTES =
  PEEK_PLAINTEXT - 1 - JSON.stringify({ m: '', t: '', r: '', s: '' }).length - 22 - 22 - 86

/** The preview of a message, shortened to fit. */
export function peekOf(payload: ChatPayload): PeekContent {
  const body = payload.body.replace(/\s+/g, ' ').trim()
  const kind = payload.type === 'image' ? 'Photo' : payload.type === 'video' ? 'Video' : null
  let text = cut(kind ? (body ? `${kind}: ${body}` : kind) : body, PEEK_TEXT_LENGTH)
  // In bytes, JSON escapes included (quotes and backslashes take two).
  const size = () => utf8(JSON.stringify(text)).length - 2
  while (size() > PEEK_TEXT_BYTES && [...text].length > 1) text = cut(text, [...text].length - 1)
  return { t: text, r: payload.ref }
}

const peekSigned = (boxId: string, ref: string, memberId: string, content: PeekContent) =>
  lp(label('peek-sig'), utf8(boxId), utf8(ref), utf8(memberId), utf8(content.t), utf8(content.r))

/**
 * Seals a preview for mailbox `boxId`, whose peek key is `key`, to go with
 * the message sent there as `ref`. Signed by `sender`'s chat identity.
 */
export async function sealPeek(
  key: string,
  boxId: string,
  ref: string,
  sender: { memberId: string; secrets: IdentitySecrets },
  content: PeekContent
) {
  const recipient = fromB64(key)
  const s = toB64(
    Ed25519.sign(sender.secrets.sigSecret, peekSigned(boxId, ref, sender.memberId, content))
  )
  const peek: Peek = { m: sender.memberId, t: content.t, r: content.r, s }
  const json = utf8(JSON.stringify(peek))
  if (json.length >= PEEK_PLAINTEXT) throw new ProtocolError('Peek too long')
  const plaintext = new Uint8Array(PEEK_PLAINTEXT)
  plaintext.set(json)
  plaintext[json.length] = 0x80
  const ephemeral = X25519.generate()
  const info = peekInfo(ephemeral.publicKey, recipient, ref)
  const okm = hkdf(X25519.dh(ephemeral.secretKey, recipient), new Uint8Array(32), info, 44)
  const sealed = await aesGcmEncrypt(okm.slice(0, 32), okm.slice(32), plaintext, info)
  return toB64(concat(ephemeral.publicKey, sealed))
}

/**
 * What the iOS extension does, for tests. Throws unless it's for `keys` and
 * signed by the member it names (`identityOf` gives their Ed25519 key).
 */
export async function openPeek(
  secret: string,
  boxId: string,
  ref: string,
  sealed: string,
  identityOf: (memberId: string) => Uint8Array | undefined
): Promise<Peek> {
  const peek = await openPeekUnsigned(fromB64(secret), ref, sealed)
  const ed = identityOf(peek.m)
  if (!ed || !Ed25519.verify(ed, peekSigned(boxId, ref, peek.m, peek), fromB64(peek.s)))
    throw new ProtocolError('Peek not signed by its sender')
  return peek
}

async function openPeekUnsigned(secret: Uint8Array, ref: string, peek: string): Promise<Peek> {
  const bytes = fromB64(peek)
  if (bytes.length !== PEEK_BYTES) throw new ProtocolError('Invalid peek')
  const epk = bytes.slice(0, 32)
  const info = peekInfo(epk, X25519.publicKeyOf(secret), ref)
  const okm = hkdf(X25519.dh(secret, epk), new Uint8Array(32), info, 44)
  const plaintext = await aesGcmDecrypt(okm.slice(0, 32), okm.slice(32), bytes.slice(32), info)
  let end = plaintext.length - 1
  while (end >= 0 && plaintext[end] === 0) end--
  if (end < 0 || plaintext[end] !== 0x80) throw new ProtocolError('Invalid peek')
  return JSON.parse(fromUtf8(plaintext.slice(0, end))) as Peek
}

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

/* --------------------------------- Images --------------------------------- */

/** Most bytes one sealed image may have, so it fits in one request. */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024
/** Images are padded to this, so the server only learns a rough size. */
const IMAGE_BLOCK = 64 * 1024

function padBlock(bytes: Uint8Array, block: number) {
  const out = new Uint8Array(Math.ceil((bytes.length + 1) / block) * block)
  out.set(bytes)
  out[bytes.length] = 0x80
  return out
}

function unpadBlock(padded: Uint8Array) {
  let end = padded.length - 1
  while (end >= 0 && padded[end] === 0) end--
  if (end < 0 || padded[end] !== 0x80) throw new ProtocolError('Invalid padding')
  return padded.slice(0, end)
}

/**
 * Seals an image once for everyone in the chat, under a key of its own
 * that only travels inside their (ratchet-encrypted) messages. The hash
 * lets them check it before opening it.
 */
export async function sealBytes(bytes: Uint8Array) {
  const key = randomBytes(32)
  const iv = randomBytes(GCM_IV_LEN)
  const ad = label('image')
  const sealed = concat(iv, await aesGcmEncrypt(key, iv, padBlock(bytes, IMAGE_BLOCK), ad))
  return { key: toB64(key), hash: toB64(sha256Hash(sealed)), sealed }
}

export async function openBytes(key: string, hash: string, sealed: Uint8Array) {
  if (toB64(sha256Hash(sealed)) !== hash) throw new ProtocolError('Image was changed')
  const ad = label('image')
  const iv = sealed.slice(0, GCM_IV_LEN)
  return unpadBlock(await aesGcmDecrypt(fromB64(key), iv, sealed.slice(GCM_IV_LEN), ad))
}

/** An image kept in someone's vault, tied to its (hashed) name there. */
export async function sealVaultBlob(key: Uint8Array, context: string, bytes: Uint8Array) {
  const salt = randomBytes(32)
  const ad = lp(label('vault-blob'), utf8(context))
  const okm = hkdf(key, salt, ad, 32 + GCM_IV_LEN)
  const padded = padBlock(bytes, IMAGE_BLOCK)
  return concat(salt, await aesGcmEncrypt(okm.slice(0, 32), okm.slice(32), padded, ad))
}

export async function openVaultBlob(key: Uint8Array, context: string, sealed: Uint8Array) {
  const ad = lp(label('vault-blob'), utf8(context))
  const okm = hkdf(key, sealed.slice(0, 32), ad, 32 + GCM_IV_LEN)
  return unpadBlock(await aesGcmDecrypt(okm.slice(0, 32), okm.slice(32), sealed.slice(32), ad))
}

/* --------------------------------- Videos --------------------------------- */

/** A video is sent in parts this big, each its own request. */
export const VIDEO_CHUNK = 4 * 1024 * 1024
/**
 * Most bytes of the MP4 the sender's device makes. The file someone picks
 * can be any size: it's re-encoded to fit under this first.
 */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
/** Most bytes of the still shown before a video plays. */
export const MAX_POSTER_BYTES = 256 * 1024
/** The poster, then the video itself. */
export const MAX_VIDEO_PARTS = 1 + Math.ceil(MAX_VIDEO_BYTES / VIDEO_CHUNK)
/** Longest video, in seconds. */
export const MAX_VIDEO_SECONDS = 6 * 60 * 60

/** Cuts a video into the parts it's sent in. */
export function videoChunks(bytes: Uint8Array) {
  const chunks: Uint8Array[] = []
  for (let start = 0; start < bytes.length; start += VIDEO_CHUNK) {
    chunks.push(bytes.subarray(start, start + VIDEO_CHUNK))
  }
  return chunks
}

const u32 = (value: number) => {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value)
  return out
}

/**
 * Each part has its place and the number of parts in its associated data,
 * so they can't be swapped or the video cut short. The key is used for
 * one video only, so the part number is a safe IV, and sealing a part
 * again gives the same bytes: a retried upload is the same upload.
 */
function partParams(index: number, total: number) {
  const iv = new Uint8Array(GCM_IV_LEN)
  iv.set(u32(index), GCM_IV_LEN - 4)
  return { iv, ad: lp(label('video'), u32(index), u32(total)) }
}

export async function sealPart(key: string, index: number, total: number, bytes: Uint8Array) {
  const { iv, ad } = partParams(index, total)
  const sealed = await aesGcmEncrypt(fromB64(key), iv, padBlock(bytes, IMAGE_BLOCK), ad)
  return { hash: toB64(sha256Hash(sealed)), sealed }
}

export async function openPart(
  key: string,
  hash: string,
  index: number,
  total: number,
  sealed: Uint8Array
) {
  if (toB64(sha256Hash(sealed)) !== hash) throw new ProtocolError('Video was changed')
  const { iv, ad } = partParams(index, total)
  return unpadBlock(await aesGcmDecrypt(fromB64(key), iv, sealed, ad))
}

export const newVideoKey = () => toB64(randomBytes(32))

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
  /**
   * Which of the group's boards it's for (0, or left out: the first). A
   * group's mailboxes get new send tokens on each new board, and an entry
   * only counts on its own board, so an old one can't be posted again there.
   */
  epoch?: number
  sig: HybridSig
}

/** A member's account identity, signed by it and by their chat identity. */
export type VouchEntry = {
  type: 'vouch'
  memberId: string
  account: PublicIdentity
  accountSig: HybridSig
  sig: HybridSig
}

/**
 * The key that notification previews to one of a member's mailboxes are
 * sealed to (see sealPeek). A higher `n` replaces it. Every browser lists
 * one, phone or not, so the others can't tell which mailboxes are phones.
 */
export type PeekEntry = {
  type: 'peek'
  memberId: string
  boxId: string
  key: string
  n: number
  sig: HybridSig
}

/**
 * A change to who runs a group, or who's in it (see applyControl). Signed
 * with the chat identity of the member making it, and numbered: each one
 * must follow the last one applied, so an old one can't be replayed and
 * two made at once can't both count.
 */
export type ControlEntry = {
  type: 'control'
  /** Who makes the change. */
  memberId: string
  n: number
  act: ControlAct
  /**
   * Whom it's about. Empty for 'leave' and 'end'; for 'moved', the id of
   * the new board, so everyone can tell they were given the same one.
   */
  target: string
  sig: HybridSig
}

/**
 * 'moved' closes this board after someone left or was removed: the group
 * goes on on a new board, whose secret only the members still in it get
 * (a 'board' message). Nothing after it on this board counts.
 */
export type ControlAct = 'owner' | 'admin' | 'unadmin' | 'remove' | 'leave' | 'end' | 'moved'
const CONTROL_ACTS: ControlAct[] = ['owner', 'admin', 'unadmin', 'remove', 'leave', 'end', 'moved']

const isBoardId = (value: string) => /^[A-Za-z0-9_-]{22}$/.test(value)

export type BoardEntry = JoinEntry | BoxEntry | VouchEntry | PeekEntry | ControlEntry

const joinMessage = (chatId: string, memberId: string, identity: PublicIdentity) =>
  lp(label('join'), utf8(chatId), utf8(memberId), identityBytes(identity))

const boxMessage = (chatId: string, entry: Omit<BoxEntry, 'sig'>) =>
  lp(
    label('box'),
    utf8(chatId),
    utf8(entry.memberId),
    utf8(entry.box.id),
    utf8(entry.box.send),
    new Uint8Array([entry.removed ? 1 : 0]),
    // The first board's entries are signed as before boards changed.
    ...(entry.epoch ? [u32(entry.epoch)] : [])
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

const vouchMessage = (
  chatId: string,
  memberId: string,
  identity: PublicIdentity,
  account: PublicIdentity
) =>
  lp(label('vouch'), utf8(chatId), utf8(memberId), identityBytes(identity), identityBytes(account))

/** Says that the account behind `account` is the one in place `memberId`. */
export function vouchEntry(
  chatId: string,
  memberId: string,
  self: IdentityKeys,
  account: IdentityKeys
): VouchEntry {
  const message = vouchMessage(chatId, memberId, self.public, account.public)
  return {
    type: 'vouch',
    memberId,
    account: account.public,
    accountSig: signWithIdentity(account.secrets, message),
    sig: signWithIdentity(self.secrets, message),
  }
}

const peekMessage = (chatId: string, entry: Omit<PeekEntry, 'sig'>) =>
  lp(
    label('peek-key'),
    utf8(chatId),
    utf8(entry.memberId),
    utf8(entry.boxId),
    fromB64(entry.key),
    u32(entry.n)
  )

export function peekEntry(
  chatId: string,
  memberId: string,
  self: IdentitySecrets,
  boxId: string,
  key: string,
  n: number
): PeekEntry {
  const unsigned = { type: 'peek' as const, memberId, boxId, key, n }
  return { ...unsigned, sig: signWithIdentity(self, peekMessage(chatId, unsigned)) }
}

export function boxEntry(
  chatId: string,
  memberId: string,
  self: IdentitySecrets,
  box: Box,
  removed = false,
  epoch = 0
): BoxEntry {
  const unsigned = { type: 'box' as const, memberId, box, removed, ...(epoch && { epoch }) }
  return { ...unsigned, sig: signWithIdentity(self, boxMessage(chatId, unsigned)) }
}

/** A member as far as the entries seen so far prove. */
export type Member = {
  memberId: string
  /** Null until they join. Never changes after that. */
  identity: PublicIdentity | null
  /** The account that vouched for them, if they write under its name. Never changes. */
  account?: PublicIdentity
  /** Each with the board it was last listed on (left out: the first). */
  boxes: (Box & { epoch?: number })[]
  /** Removed for good: a replayed "add" can't bring one back. */
  removed: string[]
  /** Each listed mailbox's peek key, by mailbox id. */
  peeks?: Record<string, { key: string; n: number }>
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
 * Applies one board entry, read from the group's board number `epoch`.
 * Anyone in the chat can write to its board, so an entry that doesn't prove
 * itself changes nothing. Returns whether it did.
 */
export function applyEntry(
  chatId: string,
  charter: Charter,
  members: Member[],
  entry: BoardEntry,
  epoch = 0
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
    if (entry.type === 'vouch') {
      if (!member.identity || member.account) return false
      const account = verifyIdentity(entry.account)
      const message = vouchMessage(chatId, member.memberId, member.identity, entry.account)
      if (!verifyWithIdentity(account, message, entry.accountSig)) return false
      if (!verifyWithIdentity(decodeIdentity(member.identity), message, entry.sig)) return false
      member.account = entry.account
      return true
    }
    if (entry.type === 'peek') {
      if (!member.identity || !member.boxes.some((b) => b.id === entry.boxId)) return false
      const current = member.peeks?.[entry.boxId]?.n ?? -1
      if (!Number.isInteger(entry.n) || entry.n <= current || entry.n > 0xffffffff) return false
      if (fromB64(entry.key).length !== 32) return false
      const message = peekMessage(chatId, entry)
      if (!verifyWithIdentity(decodeIdentity(member.identity), message, entry.sig)) return false
      member.peeks = { ...member.peeks, [entry.boxId]: { key: entry.key, n: entry.n } }
      return true
    }
    if (entry.type !== 'box' || !member.identity) return false
    const { box, removed } = entry
    // Only on the board it was made for: no carrying an old one to a new board.
    if ((entry.epoch ?? 0) !== epoch) return false
    if (member.removed.includes(box.id)) return false
    const known = member.boxes.find((b) => b.id === box.id)
    // Listed on an earlier board: this is its new send token.
    const moving = known && (known.epoch ?? 0) < epoch
    if (!removed && known && !moving) return false
    if (!removed && !known && member.boxes.length >= MAX_BOXES_PER_MEMBER) return false
    const message = boxMessage(chatId, entry)
    if (!verifyWithIdentity(decodeIdentity(member.identity), message, entry.sig)) return false
    if (moving && !removed) {
      member.boxes = member.boxes.map((b) =>
        b.id === box.id ? { id: box.id, send: box.send, ...(epoch && { epoch }) } : b
      )
      return true
    }
    if (removed) {
      member.boxes = member.boxes.filter((b) => b.id !== box.id)
      member.removed.push(box.id)
      if (member.peeks?.[box.id]) {
        member.peeks = Object.fromEntries(
          Object.entries(member.peeks).filter(([boxId]) => boxId !== box.id)
        )
      }
    } else {
      member.boxes.push({ id: box.id, send: box.send, ...(epoch && { epoch }) })
    }
    return true
  } catch {
    return false // malformed
  }
}

/* --------------------------------- Groups --------------------------------- */

/** A chat with more than two people. Only these have owners, admins and a name. */
export const isGroup = (charter: Pick<Charter, 'invited'>) => charter.invited.length >= 2

/**
 * Who runs a group, as the control entries seen so far say. The server
 * can't read or check any of it (it doesn't know who's in which chat), so
 * every member's browser applies the same signed entries in the same order
 * and refuses the ones the rules don't allow.
 *
 * `n` counts the entries applied. `gone` is everyone who left or was
 * removed, for good. `ended`: the owner deleted the group.
 *
 * `rotateBy`: someone left or was removed since the board last moved, and
 * this member (who removed them, or the owner when someone left) should
 * move it. `moves`: each move so far; the k-th took the group to board k.
 */
export type GroupState = {
  n: number
  owner: string
  admins: string[]
  gone: Record<string, 'left' | 'removed'>
  ended: boolean
  rotateBy?: string | null
  moves?: { n: number; by: string; boardId: string }[]
}

/**
 * Who should move the board now, if it's due: whoever `rotateBy` names
 * while they're still in, otherwise the owner.
 */
export function rotatorOf(group: GroupState): string | null {
  if (!group.rotateBy || group.ended) return null
  return isIn(group, group.rotateBy) ? group.rotateBy : group.owner
}

export const initialGroup = (charter: Charter): GroupState => ({
  n: 0,
  owner: charter.creator.memberId,
  admins: [],
  gone: {},
  ended: false,
})

export type Role = 'owner' | 'admin' | 'member'

export function roleOf(group: GroupState, memberId: string): Role {
  if (group.owner === memberId) return 'owner'
  return group.admins.includes(memberId) ? 'admin' : 'member'
}

/** Still in the group: hasn't left, wasn't removed, and the group wasn't deleted. */
export const isIn = (group: GroupState, memberId: string) => !group.ended && !group.gone[memberId]

/** Owners and admins can delete anyone's message for everyone, and change the group photo. */
export const canModerate = (group: GroupState, memberId: string) =>
  isIn(group, memberId) && roleOf(group, memberId) !== 'member'

/**
 * Whether `actor` may take `target` out: the owner can remove anyone else,
 * admins only people who are neither the owner nor admins.
 */
export function canRemove(group: GroupState, actor: string, target: string) {
  if (!isIn(group, actor) || !isIn(group, target) || actor === target) return false
  const role = roleOf(group, actor)
  const theirs = roleOf(group, target)
  if (role === 'owner') return true
  return role === 'admin' && theirs === 'member'
}

/**
 * Who gets a group when its owner deletes their account: whoever was added
 * to it first and is still in it, having joined. Everyone is added when the
 * group starts, in the order the charter (signed by the creator) lists them,
 * so the creator comes first, then the people they invited in that order.
 * Null if there's nobody: then the group is deleted instead.
 */
export function successorOf(
  charter: Charter,
  group: GroupState,
  joined: (memberId: string) => boolean
): string | null {
  const order = [charter.creator.memberId, ...charter.invited.map((m) => m.memberId)]
  return order.find((id) => id !== group.owner && isIn(group, id) && joined(id)) ?? null
}

const controlMessage = (chatId: string, entry: Omit<ControlEntry, 'sig'>) =>
  lp(
    label('control'),
    utf8(chatId),
    utf8(entry.memberId),
    u32(entry.n),
    utf8(entry.act),
    utf8(entry.target)
  )

export function controlEntry(
  chatId: string,
  memberId: string,
  self: IdentitySecrets,
  n: number,
  act: ControlAct,
  target = ''
): ControlEntry {
  const unsigned = { type: 'control' as const, memberId, n, act, target }
  return { ...unsigned, sig: signWithIdentity(self, controlMessage(chatId, unsigned)) }
}

/**
 * Whether the rules let `actor` do `act` to `target` now. `joined` says who
 * has joined (has a chat identity): the owner's place and admin rights only
 * go to someone who has, so they can't sit with someone who never shows up.
 */
export function controlAllowed(
  group: GroupState,
  actor: string,
  act: ControlAct,
  target: string,
  joined: (memberId: string) => boolean
) {
  if (!isIn(group, actor)) return false
  const role = roleOf(group, actor)
  switch (act) {
    case 'owner':
      return role === 'owner' && target !== actor && isIn(group, target) && joined(target)
    case 'admin':
      return (
        role === 'owner' &&
        isIn(group, target) &&
        joined(target) &&
        roleOf(group, target) === 'member'
      )
    case 'unadmin':
      return role === 'owner' && isIn(group, target) && roleOf(group, target) === 'admin'
    case 'remove':
      return canRemove(group, actor, target)
    case 'leave':
      return role !== 'owner' && !target
    case 'end':
      return role === 'owner' && !target
    case 'moved':
      // Whoever should, or the owner if they can't be waited for.
      return (
        Boolean(group.rotateBy) &&
        (actor === group.rotateBy || role === 'owner') &&
        isBoardId(target)
      )
  }
}

/**
 * Applies one control entry to `group` (changing it) if it's the next one,
 * signed by its member, and the rules allow it. Returns whether it did.
 * Only for groups, and only members with a chat identity can make one.
 */
export function applyControl(
  chatId: string,
  charter: Charter,
  members: Member[],
  group: GroupState,
  entry: ControlEntry
): boolean {
  try {
    if (!isGroup(charter) || entry?.type !== 'control') return false
    const actor = members.find((m) => m.memberId === entry.memberId)
    if (!actor?.identity) return false
    if (!CONTROL_ACTS.includes(entry.act) || typeof entry.target !== 'string') return false
    if (entry.n !== group.n + 1) return false
    if (
      entry.act !== 'moved' &&
      entry.target &&
      !members.some((m) => m.memberId === entry.target)
    ) {
      return false
    }
    const joined = (id: string) => Boolean(members.find((m) => m.memberId === id)?.identity)
    if (!controlAllowed(group, actor.memberId, entry.act, entry.target, joined)) return false
    const message = controlMessage(chatId, entry)
    if (!verifyWithIdentity(decodeIdentity(actor.identity), message, entry.sig)) return false
    const { target } = entry
    const without = (id: string) => group.admins.filter((a) => a !== id)
    switch (entry.act) {
      case 'owner':
        // The old owner stays on as an admin; the new one is owner, not both.
        group.admins = [...without(target), group.owner]
        group.owner = target
        break
      case 'admin':
        group.admins = [...group.admins, target]
        break
      case 'unadmin':
        group.admins = without(target)
        break
      case 'remove':
        group.admins = without(target)
        group.gone = { ...group.gone, [target]: 'removed' }
        group.rotateBy = actor.memberId
        break
      case 'leave':
        group.admins = without(actor.memberId)
        group.gone = { ...group.gone, [actor.memberId]: 'left' }
        group.rotateBy = group.owner
        break
      case 'end':
        group.ended = true
        group.rotateBy = null
        break
      case 'moved':
        group.moves = [...(group.moves ?? []), { n: entry.n, by: actor.memberId, boardId: target }]
        group.rotateBy = null
        break
    }
    group.n = entry.n
    return true
  } catch {
    return false // malformed
  }
}

/* --------------------------------- Photos --------------------------------- */

/**
 * A small picture sent inside a message: someone's profile picture, or a
 * group's photo. Inline rather than uploaded, so it never expires, opening
 * it fetches nothing (nobody learns it was seen), and it goes only where
 * the message goes.
 */
export type Photo = { mime: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }

/** Most bytes of a photo before base64. Browsers shrink them to about 6 KB. */
export const MAX_PHOTO_BYTES = 16 * 1024
/** Widest and tallest a photo is made. */
export const PHOTO_SIZE = 160

function checkPhoto(value: any): Photo | null {
  if (value === null) return null
  const valid =
    ['image/jpeg', 'image/png', 'image/webp'].includes(value?.mime) &&
    typeof value.data === 'string' &&
    value.data.length > 0 &&
    value.data.length <= Math.ceil((MAX_PHOTO_BYTES * 4) / 3) &&
    /^[A-Za-z0-9_-]+$/.test(value.data)
  if (!valid) throw new ProtocolError('Malformed message')
  return { mime: value.mime, data: value.data }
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
   * 'name' is from older browsers, which announced new names (ignored);
   * 'sync' asks for messages we missed;
   * 'delete' erases the sender's own text or image whose ref is in `body`.
   * 'image' and 'video' have their caption in `body`.
   * 'group' sets the group's name (in `body`, empty to clear it) or photo
   * (`photo`), as `set` says; 'avatar' sets the sender's profile picture.
   * 'board' gives the members still in a group the secret of the board it
   * moved to (`board`), only from whoever moved it.
   */
  type: 'text' | 'image' | 'video' | 'name' | 'sync' | 'delete' | 'group' | 'avatar' | 'board'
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
  /** Where to fetch an image, and how to open it. Null once erased. */
  image?: ImageRef | null
  /** Where to fetch a video, and how to open it. Null once erased. */
  video?: VideoRef | null
  /** A text's link preview, made by the sender's device. */
  preview?: LinkPreview
  /**
   * For 'delete' by a group's owner or an admin: whose message it erases
   * (for everyone). Without it, a 'delete' is only ever for the sender's own.
   */
  of?: string
  /** For 'group': which detail it sets. */
  set?: 'name' | 'photo'
  /** For 'group' setting the photo, and 'avatar'. Null removes it. */
  photo?: Photo | null
  /** For 'board': the 'moved' entry it goes with (`n`), and the new board's secret. */
  board?: { n: number; secret: string }
}

/**
 * A video sealed once for the whole chat, in parts under one key. Part 0
 * is a JPEG still, so someone can see what it is before downloading it;
 * `parts` has each part's hash, in order.
 */
export type VideoRef = {
  id: string
  token: string
  key: string
  parts: string[]
  mime: 'video/mp4'
  width: number
  height: number
  /** Seconds. */
  duration: number
  /** Of the video, without the poster. */
  bytes: number
}

/**
 * An image sealed once for the whole chat. `id` and `token` find it on the
 * server; `key` opens it, and `hash` checks it's what was sent.
 */
export type ImageRef = {
  id: string
  token: string
  key: string
  hash: string
  mime: 'image/jpeg' | 'image/png' | 'image/webp'
  width: number
  height: number
  bytes: number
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
  /**
   * The secrets of the boards the group moved to since it started, in
   * order, so the reader can follow who runs it from the start.
   */
  boards?: string[]
  messages: ChatPayload[]
  /** The sender's verified addresses, for the reader's allowlist. Optional. */
  sender?: AddressClaim
  /** The sender's account, under its name (see VouchEntry). Optional. */
  vouch?: VouchEntry
}

const isRef = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value)

/** When a message disappears (ms), or null if it stays. */
export const expiresAt = ({ sentAt, ttl }: Pick<ChatPayload, 'sentAt' | 'ttl'>) =>
  ttl ? Date.parse(sentAt) + ttl * 1000 : null

/** Texts, images and videos: what people write, as opposed to housekeeping. */
export const isContent = (payload: Pick<ChatPayload, 'type'>) =>
  payload.type === 'text' || payload.type === 'image' || payload.type === 'video'

/** Deleted or expired: never shown or sent, even before it's been erased. */
export function isGone(payload: ChatPayload) {
  if (!isContent(payload)) return false
  const expiry = expiresAt(payload)
  if (expiry !== null && expiry <= Date.now()) return true
  return !payload.body && !payload.image && !payload.video
}

const isB64 = (value: unknown, length: number) =>
  typeof value === 'string' && value.length === length && /^[A-Za-z0-9_-]+$/.test(value)
const isSize = (value: unknown) => Number.isInteger(value) && (value as number) > 0

function checkImage(value: any): ImageRef | null {
  if (value === null || value === undefined) return null
  const valid =
    isB64(value.id, 22) &&
    isB64(value.token, 43) &&
    isB64(value.key, 43) &&
    isB64(value.hash, 43) &&
    ['image/jpeg', 'image/png', 'image/webp'].includes(value.mime) &&
    isSize(value.width) &&
    value.width <= 16_384 &&
    isSize(value.height) &&
    value.height <= 16_384 &&
    isSize(value.bytes) &&
    value.bytes <= MAX_IMAGE_BYTES
  if (!valid) throw new ProtocolError('Malformed message')
  const { id, token, key, hash, mime, width, height, bytes } = value
  return { id, token, key, hash, mime, width, height, bytes }
}

function checkVideo(value: any): VideoRef | null {
  if (value === null || value === undefined) return null
  const valid =
    isB64(value.id, 22) &&
    isB64(value.token, 43) &&
    isB64(value.key, 43) &&
    Array.isArray(value.parts) &&
    value.parts.every((hash: unknown) => isB64(hash, 43)) &&
    value.mime === 'video/mp4' &&
    isSize(value.width) &&
    value.width <= 8192 &&
    isSize(value.height) &&
    value.height <= 8192 &&
    typeof value.duration === 'number' &&
    value.duration > 0 &&
    value.duration <= MAX_VIDEO_SECONDS &&
    isSize(value.bytes) &&
    value.bytes <= MAX_VIDEO_BYTES &&
    value.parts.length === 1 + Math.ceil(value.bytes / VIDEO_CHUNK)
  if (!valid) throw new ProtocolError('Malformed message')
  const { id, token, key, mime, width, height, duration, bytes } = value
  return { id, token, key, parts: [...value.parts], mime, width, height, duration, bytes }
}

export function checkPayload(value: any, chatId: string): ChatPayload {
  const ttl = isContent(value ?? {}) ? (value.ttl ?? null) : null
  const valid =
    value?.v === 1 &&
    ['text', 'image', 'video', 'name', 'sync', 'delete', 'group', 'avatar', 'board'].includes(
      value.type
    ) &&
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
  const payload: ChatPayload = {
    v: 1,
    type,
    chatId,
    ref,
    sentAt,
    body,
    ttl,
    name: cleanName(value.name),
    card,
  }
  if (type === 'image') payload.image = checkImage(value.image)
  if (type === 'video') payload.video = checkVideo(value.video)
  if (type === 'text') {
    const preview = checkPreview(value.preview, body)
    if (preview) payload.preview = preview
  }
  if (type === 'delete' && value.of !== undefined) {
    if (!isRef(value.of)) throw new ProtocolError('Malformed message')
    payload.of = value.of
  }
  if (type === 'group') {
    if (value.set === 'name') {
      if (body !== cleanName(body)) throw new ProtocolError('Malformed message')
      payload.set = 'name'
    } else if (value.set === 'photo') {
      if (body) throw new ProtocolError('Malformed message')
      payload.set = 'photo'
      payload.photo = checkPhoto(value.photo)
    } else throw new ProtocolError('Malformed message')
  }
  if (type === 'avatar') {
    if (body) throw new ProtocolError('Malformed message')
    payload.photo = checkPhoto(value.photo)
  }
  if (type === 'board') {
    const { n, secret } = value.board ?? {}
    const ok = !body && Number.isInteger(n) && n > 0 && n <= 0xffffffff && isBoardSecret(secret)
    if (!ok) throw new ProtocolError('Malformed message')
    payload.board = { n, secret }
  }
  return payload
}

/** A board secret as sent: 32 bytes, base64url. */
function isBoardSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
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
  const boards = invitation.boards ?? []
  if (!Array.isArray(boards) || boards.length > MAX_BOARDS || !boards.every(isBoardSecret)) {
    throw new ProtocolError('Malformed invitation')
  }
  const members = membersOf(invitation.charter)
  if (
    invitation.box.memberId !== invitation.charter.creator.memberId ||
    !applyEntry(keys.chatId, invitation.charter, members, invitation.box, boards.length)
  ) {
    throw new ProtocolError('Invalid sender mailbox')
  }
  if (
    invitation.vouch !== undefined &&
    (invitation.vouch?.memberId !== invitation.charter.creator.memberId ||
      !applyEntry(keys.chatId, invitation.charter, members, invitation.vouch))
  ) {
    throw new ProtocolError('Invalid sender account')
  }
  const messages = invitation.messages.map((m) => checkPayload(m, keys.chatId))
  return { invitation, keys, members, messages }
}
