/**
 * Anonymous chat, one browser's side of it. No browser APIs: storage and
 * network are passed in, so tests run this exact code.
 *
 * Two kinds of requests, which must never mix: `signedIn` (with cookies: the
 * server knows who's asking) for passes, cards and invitations, and
 * `anonymous` for everything about actual chats.
 */
import { type Bytes, fromB64, fromUtf8, randomBytes, toB64, utf8 } from '../e2ee/bytes.js'
import {
  type DeviceBundle,
  type DeviceSecrets,
  type IdentityKeys,
  type OneTimeUpload,
  type PublicIdentity,
  generateDevice,
  generateOneTimePrekeys,
  prekeysDue,
  rotatePrekeys,
  sameIdentity,
  verifyBundle,
} from '../e2ee/keys.js'
import { DecryptError, ProtocolError, sha256Hash } from '../e2ee/primitives.js'
import { ChainStartMissingError, decodeHeader } from '../e2ee/ratchet.js'
import { safetyNumber } from '../e2ee/safety_number.js'
import {
  type Envelope,
  type LocalDevice,
  type PeerRecord,
  openFrom,
  sessionIdOf,
  sealFor,
} from '../e2ee/session.js'
import {
  type AddressProof,
  type PublicKeyB64,
  PROOF_RENEW_MS,
  addressHash,
  claimedHashes,
  makeClaim,
  normalizeAddress,
  proofKeyOf,
  proofUsable,
} from './address_proof.js'
import { type LinkPreview, checkPreview } from './links.js'
import { type Pass, type SignedIn, fetchPasses } from './passes.js'
import {
  type BoardEntry,
  type Box,
  type Charter,
  type ChatPayload,
  type ControlAct,
  type GroupState,
  type Photo,
  type Role,
  type ImageRef,
  type Invitation,
  type JoinKey,
  type Member,
  type Retention,
  type VideoRef,
  MAX_IMAGE_BYTES,
  MAX_INVITED,
  MAX_PHOTO_BYTES,
  MAX_POSTER_BYTES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  applyControl,
  applyEntry,
  boardKeys,
  boxEntry,
  canModerate,
  controlAllowed,
  controlEntry,
  initialGroup,
  isGroup,
  isIn,
  nextBoardSecret,
  roleOf,
  rotatorOf,
  successorOf,
  chatIdentity,
  chatKeys,
  checkInvitation,
  checkPayload,
  cleanName,
  createCharter,
  expiresAt,
  isContent,
  isGone,
  joinEntry,
  membersOf,
  newChatSecret,
  newPeekKeys,
  newRef,
  newVideoKey,
  openBytes,
  openItem,
  openPart,
  peekEntry,
  peekOf,
  randomPeek,
  ringFor,
  ringKey,
  sealBytes,
  sealItem,
  sealPart,
  sealPeek,
  type PeekKeys,
  vaultKeys,
  videoChunks,
  vouchEntry,
} from './protocol.js'
import { type Anonymous, type LocalStore, Vault } from './vault.js'

/** Who to invite: an address you typed, or someone's contact card. */
export type Recipient = { address?: string; card?: string; label: string }

/** A chosen name as shown: without invisible formatting characters (\p{Cf}). */
export function plainName(name: string) {
  return name
    .replace(/\p{Cf}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** What two names have to share to look the same on screen. */
function nameKey(name: string) {
  return plainName(name).normalize('NFKC').toLocaleLowerCase()
}

/**
 * Keys that don't match what we know about someone (M-A). `changed`: their
 * account isn't the one we saw before for this address or card, or isn't
 * the one we invited. `unconfirmed`: someone we know by these addresses
 * wrote without their account vouching for them. `pins` are the contact
 * pins it's about, and `account` the account seen now.
 */
export type KeyWarning = { kind: 'changed' | 'unconfirmed'; pins: string[]; account: string | null }

/** A chat, as all of this person's browsers know it. */
export type ChatRecord = {
  chatId: string
  secret: string
  /**
   * The secrets of the boards a group moved to, in order (the first board's
   * comes from `secret`). Each move leaves out whoever left or was removed.
   */
  boards?: string[]
  charter: Charter
  selfId: string
  /** Our place, if we were invited. */
  joinKey: JoinKey | null
  createdAt: string
  /** Our name here, or null for the account name. */
  name: string | null
  /** How long our messages here last. Unset: our default for all chats. */
  retention?: Retention
  /** Started under a chat name: never reopened by typing the same people. */
  separate: boolean
  /** Our card for this chat's members. */
  card: string | null
  readAt: string
  /**
   * Whom we invited, and which of their browsers have the invitation.
   * `account`: the account whose keys we sealed it to. `held`: new keys for
   * them that we didn't send to, because they aren't the ones we know.
   */
  invited: (Recipient & { memberId: string; devices: string[]; account?: string; held?: string })[]
  /** Identities as first seen (memberId to fingerprint). */
  pins: Record<string, string>
  /** Accounts that vouched for members, as first seen (memberId to fingerprint). */
  accounts?: Record<string, string>
  /** Members whose keys don't match what we know (memberId to warning). */
  warnings?: Record<string, KeyWarning>
  /**
   * A chat someone started with us that we haven't accepted yet: only who
   * it's from is shown. Declined ones are kept (emptied) so the same chat
   * can't come back as a new request.
   */
  request?: 'pending' | 'declined'
  /**
   * A group's owner and admins, and who left or was removed, as the newest
   * board entries any of our browsers applied say (see GroupState).
   */
  control?: GroupState
  /** A group's name and photo, each from the newest change allowed. */
  group?: GroupInfo
  /** Our profile picture went out here as of this change (see `setAvatar`). */
  avatarSent?: string
  /**
   * We left, were removed, or the owner deleted the group: nothing more is
   * sent or received. 'forgotten': we deleted the chat (or the owner deleted
   * the group), so it's emptied and no longer listed.
   */
  over?: 'left' | 'removed' | 'ended' | 'forgotten'
}

/** A group's name and photo, and when each was set (the newest wins). */
export type GroupInfo = {
  name: string | null
  nameAt?: string
  photo: Photo | null
  photoAt?: string
}

/** Who may start chats with us (kept on the server, so turned-away ones don't notify). */
export type MessageRequests = 'open' | 'ask' | 'block'

/** Who may send us images: everyone, only once we say so, or nobody. */
export type ImageSetting = 'auto' | 'ask' | 'block'

/**
 * What we did with someone's image, the same in all our browsers. Unset:
 * not decided yet. 'lost' couldn't be fetched (expired or tampered with).
 */
export type ImageState = 'ask' | 'saved' | 'declined' | 'blocked' | 'lost'

export type ChatMessage = { memberId: string; payload: ChatPayload; imageState?: ImageState }

/** An image to send, already resized (and stripped of its metadata). */
export type OutgoingImage = {
  bytes: Uint8Array
  mime: ImageRef['mime']
  width: number
  height: number
}

/** A video to send, already re-encoded (and stripped of its metadata). */
export type OutgoingVideo = {
  bytes: Uint8Array
  /** A JPEG still, shown before it plays. */
  poster: Uint8Array
  width: number
  height: number
  duration: number
}

/**
 * A video on its way out. Its parts go up outside the chat lock, so the
 * chat keeps working meanwhile; a retry skips what's up already.
 */
export type VideoUpload = {
  chatId: string
  ref: string
  caption: string
  ttl: Retention
  video: OutgoingVideo
  id: string
  token: string
  key: string
  /** Each part's hash, filled in as they're sealed. Part 0 is the poster. */
  hashes: string[]
  /** Parts up for the chat. */
  sent: Set<number>
  /** Parts in our own vault. */
  kept: Set<number>
}

/** Progress through a video's parts. */
export type PartProgress = (done: number, total: number) => void

const messageName = (chatId: string, memberId: string, ref: string) =>
  `message/${chatId}/${memberId}/${ref}`
/** Where an image is kept in the vault, next to its message. */
const imageName = (chatId: string, memberId: string, ref: string) =>
  `image/${chatId}/${memberId}/${ref}`
/** Where part `part` of a video is kept (0 is its poster). */
const videoName = (chatId: string, memberId: string, ref: string, part: number) =>
  `video/${chatId}/${memberId}/${ref}/${part}`

/** What a message keeps in the vault apart from itself. */
function blobNames({ memberId, payload }: ChatMessage) {
  if (payload.type === 'image') return [imageName(payload.chatId, memberId, payload.ref)]
  if (payload.type === 'video' && payload.video) {
    return payload.video.parts.map((_, i) => videoName(payload.chatId, memberId, payload.ref, i))
  }
  return []
}

/**
 * What stays of a deleted or expired message: who wrote and when, under
 * which name. Names in a chat come from messages, and it keeps late copies
 * from bringing the text back.
 */
const erased = ({ memberId, payload: { preview: _, ...payload } }: ChatMessage): ChatMessage => ({
  memberId,
  payload: {
    ...payload,
    body: '',
    ...(payload.type === 'image' && { image: null }),
    ...(payload.type === 'video' && { video: null }),
    ...(payload.photo !== undefined && { photo: null }),
  },
})

/** Anything of a message left to erase: words, an image or video, or a picture. */
const hasContent = ({ payload }: ChatMessage) =>
  Boolean(payload.body || payload.image || payload.video || payload.photo)

/** This browser's part of a chat: its mailbox, sessions and unsaved messages. */
type LocalChat = {
  box: Box & { read: string }
  secrets: DeviceSecrets
  announced: boolean
  peers: Record<string, PeerRecord>
  /** Decrypted but not in the vault yet. They can't be decrypted again. */
  unsaved: ChatMessage[]
  /** Browsers waiting for messages of ours they missed. */
  syncs: { box: string; body: string }[]
  /** How far this browser has read the board it's on (`epoch`). */
  after: number
  /** Which of a group's boards this browser reads (0: the first). */
  epoch?: number
  /** That board has moved on ('moved'): nothing more on it counts. */
  closed?: boolean
  /** The board our mailbox was last listed on, with its current send token. */
  boxEpoch?: number
  /** A send token about to replace ours, kept so that trying again uses the same one. */
  nextSend?: string
  /** When our mailbox got its newest send token, while the old one still works too. */
  rekeyedAt?: number
  members: Member[]
  /** Our vouch is on the board (or we've posted it). */
  vouched?: boolean
  /** Whether this phone is notified about new texts here. Unset: on (the default). */
  notify?: 'on' | 'off'
  /** The server may have this mailbox linked to a phone, so turning off must tell it. */
  pushed?: boolean
  /** A bundle with new signed prekeys, kept until the server has it. */
  unsentBundle?: string
  /** What notification previews to this mailbox are sealed to, and whether it's on the board. */
  peek?: PeekKeys & { posted?: boolean }
  /** What this phone's notifications show for this chat. Unset: as in Settings. */
  preview?: PreviewChoice
  /** A group's control entries applied so far, by this browser's reading of the board. */
  group?: GroupState
  /** This phone was asked once whether to turn on a group's notifications. */
  asked?: boolean
  /** Our mailbox here is gone: we left, were removed, or the group was deleted. */
  retired?: boolean
}

/** What a notification shows: the sender's name, the message, both or neither. */
export type Preview = { name: boolean; text: boolean }
/** One chat's choice. A missing part follows the phone's setting. */
export type PreviewChoice = { name?: boolean; text?: boolean }

/**
 * One chat as the notification extension sees it (NotificationService.swift):
 * this mailbox's peek secret, what to show, and the members whose signed
 * previews it accepts, under the names the app shows them by.
 */
export type PreviewKeys = {
  thread: string
  box: string
  secret: string
  name: boolean
  text: boolean
  members: { id: string; key: string; name?: string }[]
}

/**
 * Groups a chat's notifications on this phone. Only ever on the phone (the
 * notification extension sets it), and not the chat id itself.
 */
export const threadOf = (chatId: string) =>
  toB64(sha256Hash(utf8(`Chatter/notification-thread/${chatId}`))).slice(0, 22)

/** What this phone's notifications show (kept on this phone only). */
const PREVIEW = 'preview'
const DEFAULT_PREVIEW: Preview = { name: true, text: true }

/** Sealed once and re-sent as is: sealing again would desync the ratchet. */
type Outgoing = {
  id: string
  messages: (Box & { ref: string; body: string; ring: string; peek?: string })[]
}

type Waiting = { id: number; box: string; body: string }

type Options = {
  account: LocalDevice
  accountName: string
  store: LocalStore
  signedIn: SignedIn
  anonymous: Anonymous
  /** The clock, for tests. */
  now?: () => number
  /** The pause between sending each mailbox its copy (ms), for tests. */
  spread?: () => number
}

const DEFAULT_RETENTION = 'settings/retention'
/** Our profile picture, shown where we write under our account name. */
const AVATAR = 'settings/avatar'
type Avatar = { photo: Photo | null; at: string }
const ALLOWLIST = 'settings/allowlist'
const IMAGES = 'settings/images'
/** Invitations already opened, by session id, so one sent again is ignored. */
const SEEN_INVITATIONS = 'invitations/seen'
const MAX_SEEN_INVITATIONS = 1000
/** How long the server keeps an image for people to fetch (days). */
const IMAGE_DAYS = 30
const PROOF = 'address-proof'
/**
 * Which account each address or card led to, and which accounts we've
 * verified, the same in all our browsers (M-A). Keys: `a:` and an address
 * hash, or `c:` and a card's hash.
 */
const CONTACTS = 'settings/contacts'
type Contacts = { pins: Record<string, string>; verified: string[] }
const PASSES_KEPT = 20
const CARDS_KEPT = 5
/** One-time keys per upload. Each starts one session with one other browser. */
const ONE_TIME_KEYS = 6
/** Stop adding keys if they're taken but never used. */
const MAX_UNUSED_KEYS = 60
const PASSES_LOW = 8
const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/**
 * How often to look again for people who haven't joined, by how long ago
 * we last wrote: often at first, when they're most likely signing up, then
 * less and less. After 30 days (when invitations expire) not at all, until
 * we write again. Each look costs a pass.
 */
const RECHECKS: [age: number, every: number][] = [
  [5 * MINUTE, 30 * SECOND],
  [30 * MINUTE, MINUTE],
  [HOUR, 10 * MINUTE],
  [DAY, HOUR],
  [7 * DAY, 6 * HOUR],
  [30 * DAY, DAY],
]
const RECHECKS_KEY = 'rechecks'
/** Tries before giving up on a message whose chain never started. */
const MAX_HELD = 20
/** An invitation must fit in one envelope; later messages follow by sync. */
const MAX_INVITATION_TEXT = 24_000
const MAX_SYNC = 500
export const MAX_MESSAGE_LENGTH = 10_000

function checkText(text: string) {
  if (!text.trim() || text.length > MAX_MESSAGE_LENGTH) throw new Error('That message is too long.')
}

function checkImage(image: OutgoingImage, caption: string) {
  if (caption.length > MAX_MESSAGE_LENGTH) throw new Error('That message is too long.')
  if (!image.bytes.length || image.bytes.length > MAX_IMAGE_BYTES) {
    throw new Error('That image is too large.')
  }
}

function checkOutgoingPhoto(photo: Photo | null) {
  if (photo === null) return
  const mimes: Photo['mime'][] = ['image/jpeg', 'image/png', 'image/webp']
  if (!mimes.includes(photo.mime) || !/^[A-Za-z0-9_-]+$/.test(photo.data)) {
    throw new Error("That picture can't be used.")
  }
  if (fromB64(photo.data).length > MAX_PHOTO_BYTES) throw new Error('That picture is too large.')
}

const restatedRef = (chatId: string, set: 'name' | 'photo', at: string) =>
  toB64(sha256Hash(utf8(`Chatter/restate/${chatId}/${set}/${at}`))).slice(0, 22)

/**
 * A group's owner repeating its name or photo for a new browser (see
 * `restatements`), rather than changing it: not worth a line in the chat.
 */
export const isRestatement = ({ chatId, ref, set, sentAt }: ChatPayload) =>
  Boolean(set) && ref === restatedRef(chatId, set!, sentAt)

function checkVideo(video: OutgoingVideo, caption: string) {
  if (caption.length > MAX_MESSAGE_LENGTH) throw new Error('That message is too long.')
  if (!video.bytes.length || video.bytes.length > MAX_VIDEO_BYTES) {
    throw new Error('That video is too large.')
  }
  if (!(video.duration > 0 && video.duration <= MAX_VIDEO_SECONDS)) {
    throw new Error('That video is too long.')
  }
  if (!video.poster.length || video.poster.length > MAX_POSTER_BYTES) {
    throw new Error("That video's preview couldn't be made.")
  }
}

/** Server errors worth trying a part again for. Others won't change. */
const retryable = (error: unknown) => {
  const status = statusOf(error)
  return status === undefined || status === 429 || status >= 500
}
const PART_TRIES = 3

/** As the server stores them: it hands out one of `keys` at a time. */
function packKeys({ batch, opks, pqOpks }: OneTimeUpload) {
  return {
    batch: JSON.stringify(batch),
    keys: opks.map((opk, i) => JSON.stringify({ opk, pqOpk: pqOpks[i] })),
  }
}

const fingerprint = (identity: PublicIdentity) =>
  toB64(sha256Hash(utf8(`${identity.sig}.${identity.dh}.${identity.pq}`)))

/** Where we keep which account an address or a card led to. */
const pinKeyOf = ({ address, card }: { address?: string; card?: string }) =>
  card
    ? `c:${toB64(sha256Hash(utf8(card)))}`
    : `a:${addressHash(normalizeAddress(address ?? '') ?? address ?? '')}`

/** The account behind a lookup's keys, or 'mixed' if they disagree. */
const accountOfBundles = (bundles: DeviceBundle[]) => {
  const [first] = bundles.map((b) => fingerprint(b.identity))
  return bundles.every((b) => fingerprint(b.identity) === first) ? first : 'mixed'
}

const byTime = (a: ChatMessage, b: ChatMessage) =>
  Date.parse(a.payload.sentAt) - Date.parse(b.payload.sentAt) ||
  (a.payload.ref < b.payload.ref ? -1 : 1)

/** A plain ISO time, and never in the future (that would pin a message last). */
const receivedAt = (payload: ChatPayload): ChatPayload => ({
  ...payload,
  sentAt: new Date(Math.min(Date.parse(payload.sentAt), Date.now())).toISOString(),
})

const statusOf = (error: unknown) => (error as { status?: number })?.status

/** Emptied and off the list: we deleted it, or its owner deleted the group. */
const isHidden = (record: ChatRecord) => record.over === 'ended' || record.over === 'forgotten'

/** How often a group change is tried again when someone else's took its place first. */
const CONTROL_TRIES = 3

/** Every board's secret, oldest first: the first from the chat's secret, then each move's. */
const boardSecrets = (record: ChatRecord) => [
  fromB64(record.secret),
  ...(record.boards ?? []).map((secret) => fromB64(secret)),
]

/** The newest board we have the secret of (0: the first). */
const latestEpoch = (record: ChatRecord) => record.boards?.length ?? 0

/** Whether `next` is `known` with more boards after it (a later invitation, say). */
const extendsBoards = (next: string[] | undefined, known: string[] | undefined): next is string[] =>
  Boolean(
    next && next.length > (known?.length ?? 0) && (known ?? []).every((s, i) => next[i] === s)
  )

/**
 * How long a mailbox's old send token keeps working after a move, at most,
 * for members who haven't picked up the new board yet: as long as unread
 * messages last. It goes sooner once everyone still in has moved.
 */
const OLD_SEND_MS = 30 * 24 * 60 * 60 * 1000

export class ChatClient {
  readonly vault: Vault
  private readonly chats = new Map<string, LocalChat>()
  /** The push token each chat was last sent with, since this client opened. */
  private readonly notified = new Map<string, string>()
  private readonly identities = new Map<string, IdentityKeys>()
  private readonly held = new Map<number, number>()
  private passes: Pass[] = []
  private cards: string[] = []
  /** Front-door keys, so each message to someone who hasn't joined isn't a lookup. */
  private readonly doors = new Map<string, DeviceBundle[]>()

  private constructor(private readonly options: Options) {
    this.vault = new Vault(
      vaultKeys(options.account.identity.secrets),
      options.store,
      options.anonymous
    )
  }

  /**
   * Runs `work` as the only tab doing so (`lock`). Tabs share storage but not
   * memory, so if another one ran since, this one first forgets what it
   * remembers: continuing from old session state would break the session.
   */
  async exclusive<T>(lock: (work: () => Promise<T>) => Promise<T>, work: () => Promise<T>) {
    return lock(async () => {
      const turn = (await this.options.store.get<string>('turn')) ?? ''
      if (turn !== this.turn) {
        this.chats.clear()
        await this.loadStored()
      }
      this.turn = newRef()
      await this.options.store.put('turn', this.turn)
      return work()
    })
  }

  private turn = ''

  private async loadStored() {
    this.passes = (await this.options.store.get<Pass[]>('passes')) ?? []
    this.cards = (await this.options.store.get<string[]>('cards')) ?? []
    await this.vault.load()
  }

  /** Call this and every method that changes anything while holding the lock. */
  static async open(options: Options) {
    const client = new ChatClient(options)
    await client.loadStored()
    try {
      await client.vault.sync()
    } catch (error) {
      if (statusOf(error) !== 404) throw error
      await client.spend((pass) => options.anonymous('vault/create', { ...client.vault.id, pass }))
    }
    return client
  }

  /* --------------------------------- Passes -------------------------------- */

  /** Keeps some ready, so using one can't be timed back to getting it. */
  async stockUp() {
    while (this.cards.length < CARDS_KEPT) {
      const { card } = await this.options.signedIn<{ card: string }>('GET', '/door/card')
      this.cards.push(card)
    }
    await this.options.store.put('cards', this.cards)
    if (this.passes.length < PASSES_LOW) await this.getPasses()
  }

  private async getPasses() {
    const fresh = await fetchPasses(
      this.options.signedIn,
      PASSES_KEPT - this.passes.length,
      this.options.anonymous
    )
    this.passes.push(...fresh)
    await this.options.store.put('passes', this.passes)
  }

  /**
   * Drops the cards kept for handing out if they're from before the account
   * turned cards off (in this browser or another), since they'd reach nobody.
   */
  private async keepCardsFrom(version: number) {
    const kept = (await this.options.store.get<number>('cardVersion')) ?? 0
    if (kept === version) return
    this.cards = []
    await this.options.store.put('cards', this.cards)
    await this.options.store.put('cardVersion', version)
  }

  /**
   * Turns off every contact card handed out so far: people who have one can
   * no longer start a new chat with it. Chats already going are unchanged.
   */
  async turnOffCards() {
    const { cardVersion } = await this.options.signedIn<{ cardVersion: number }>(
      'POST',
      '/door/cards/off'
    )
    await this.keepCardsFrom(cardVersion)
  }

  private async takeCard() {
    if (!this.cards.length) await this.stockUp()
    const card = this.cards.shift()!
    await this.options.store.put('cards', this.cards)
    return card
  }

  private async spend<T>(use: (pass: Pass) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (!this.passes.length) await this.getPasses()
      const pass = this.passes.shift()!
      // Gone before it's used: a pass tried twice would link the two tries.
      await this.options.store.put('passes', this.passes)
      try {
        return await use(pass)
      } catch (error) {
        // An expired pass: the rest are just as old.
        if (statusOf(error) !== 402 || attempt > 0) throw error
        this.passes = []
      }
    }
  }

  /* --------------------------------- Reading ------------------------------- */

  record(chatId: string) {
    const record = this.vault.get<ChatRecord>(`chat/${chatId}`)
    if (!record) throw new Error('Unknown chat')
    return record
  }

  private updateRecord(chatId: string, change: (record: ChatRecord) => ChatRecord) {
    return this.vault.update<ChatRecord>(`chat/${chatId}`, (current) => change(current!))
  }

  /** Newest activity first. */
  list() {
    return this.vault
      .list<ChatRecord>('chat/')
      .filter((record) => record.request !== 'declined' && !isHidden(record))
      .map((record) => {
        const messages = this.messages(record.chatId)
        const latest = messages.findLast((m) => m.payload.type !== 'delete')
        const lastAt = latest?.payload.sentAt ?? record.createdAt
        const unread = messages.some(
          (m) =>
            m.memberId !== record.selfId &&
            isContent(m.payload) &&
            !isGone(m.payload) &&
            m.payload.sentAt > record.readAt
        )
        return { record, messages, lastAt, unread }
      })
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt))
  }

  messages(chatId: string) {
    return (
      this.vault
        .list<ChatMessage>(`message/${chatId}/`)
        // Name changes kept before they stopped being recorded.
        .filter((m) => m.payload.type !== 'name')
        .sort(byTime)
    )
  }

  /**
   * Everyone else, under the name they use here now.
   *
   * Anyone can pick any name, so a name that matches another member's (or
   * what you call another member) gets what you call them, or a short tag
   * from their id, added: one person can't pass for another in a group.
   */
  people(chatId: string) {
    const record = this.record(chatId)
    const messages = this.messages(chatId)
    const ids = [record.charter.creator, ...record.charter.invited].map((m) => m.memberId)
    const others = ids
      .filter((id) => id !== record.selfId)
      .map((memberId) => {
        const latest = messages.findLast((m) => m.memberId === memberId)?.payload
        const invited = record.invited.find((i) => i.memberId === memberId)
        const chosen = latest?.name ? plainName(latest.name) : ''
        return { memberId, latest, invited, chosen }
      })
    const claims = new Map<string, Set<string>>()
    const claim = (name: string | undefined, memberId: string) => {
      const key = name ? nameKey(name) : ''
      if (!key) return
      claims.set(key, (claims.get(key) ?? new Set()).add(memberId))
    }
    for (const { memberId, invited, chosen } of others) {
      claim(chosen, memberId)
      claim(invited?.label, memberId)
    }
    if (record.name) claim(record.name, record.selfId)
    const shared = (name: string) => (claims.get(nameKey(name))?.size ?? 0) > 1

    const control = this.control(chatId)
    const group = isGroup(record.charter)
    const avatars = this.avatars(chatId, messages)
    return others.map(({ memberId, latest, invited, chosen }) => {
      let name = chosen || invited?.label || (latest ? 'Someone' : 'Invited participant')
      if (chosen && shared(chosen)) {
        const label = invited?.label
        name =
          label && nameKey(label) !== nameKey(chosen)
            ? `${chosen} (${label})`
            : `${chosen} (#${memberId.slice(0, 4)})`
      }
      return {
        memberId,
        wrote: Boolean(latest),
        joined: Boolean(record.pins[memberId]),
        /** Their account vouched for them here (they write under its name). */
        vouched: Boolean(record.accounts?.[memberId]),
        keyWarning: record.warnings?.[memberId] ?? null,
        name,
        card: latest?.card ?? null,
        invited: invited
          ? { address: invited.address, card: invited.card, label: invited.label }
          : null,
        /** In a group: owner, admin or member. Null in a chat of two. */
        role: group ? roleOf(control, memberId) : null,
        /** Left or was removed from the group: no longer gets or sends anything here. */
        gone: control.gone[memberId] ?? null,
        avatar: avatars.get(memberId) ?? null,
      }
    })
  }

  /** Each member's profile picture: from their newest 'avatar' message. */
  private avatars(chatId: string, messages = this.messages(chatId)) {
    const found = new Map<string, Photo | null>()
    for (const { memberId, payload } of messages) {
      if (payload.type === 'avatar') found.set(memberId, payload.photo ?? null)
    }
    return found
  }

  /** A group's owner and admins, and who's gone. For a chat of two, nobody runs it. */
  private control(chatId: string): GroupState {
    const record = this.record(chatId)
    return record.control ?? initialGroup(record.charter)
  }

  /**
   * Everything about a group that its screens need, or null for a chat of
   * two. `role` is ours; `over` says why we can't write here any more.
   */
  group(chatId: string) {
    const record = this.record(chatId)
    if (!isGroup(record.charter)) return null
    const control = this.control(chatId)
    const self = record.selfId
    return {
      name: record.group?.name ?? null,
      photo: record.group?.photo ?? null,
      owner: control.owner,
      admins: control.admins,
      role: roleOf(control, self) as Role,
      over: record.over && record.over !== 'forgotten' ? record.over : null,
      /** What we may do to each other member, by id. */
      can: (memberId: string) => {
        const joined = Boolean(record.pins[memberId])
        const allowed = (act: ControlAct) =>
          !record.over && controlAllowed(control, self, act, memberId, () => joined)
        return {
          owner: allowed('owner'),
          admin: allowed('admin'),
          unadmin: allowed('unadmin'),
          remove: allowed('remove'),
          deleteMessages: !record.over && canModerate(control, self),
        }
      },
      canLeave: !record.over && controlAllowed(control, self, 'leave', '', () => true),
      canDelete: !record.over && controlAllowed(control, self, 'end', '', () => true),
      canSetPhoto: !record.over && canModerate(control, self),
      canRename: !record.over && isIn(control, self),
    }
  }

  /** People currently using their account name with us, for suggestions. */
  contacts() {
    const found = new Map<string, Recipient & { chatId: string }>()
    for (const { record } of this.list()) {
      if (record.request) continue // not someone we've agreed to talk to
      for (const person of this.people(record.chatId)) {
        if (person.card) {
          found.set(person.card, { card: person.card, label: person.name, chatId: record.chatId })
        }
      }
    }
    return [...found.values()]
  }

  /**
   * Our chat with exactly these people, found by how *we* know them. Never
   * by who they really are: that would show who's behind a chat name.
   */
  find(recipients: Recipient[]) {
    const wanted = recipients.map((r) => r.card ?? r.address)
    for (const { record } of this.list()) {
      if (record.separate || record.request || record.over) continue
      const people = this.people(record.chatId).filter((p) => !p.gone)
      const used = new Set<string | undefined>()
      const matches =
        people.length === wanted.length &&
        people.every((p) => {
          const key = wanted.find(
            (w) =>
              w &&
              !used.has(w) &&
              (w === p.card || w === p.invited?.address || w === p.invited?.card)
          )
          used.add(key)
          return key !== undefined
        })
      if (matches) return record.chatId
    }
    return null
  }

  /**
   * One per member who joined. When both of us wrote under our account
   * names, the number is over our accounts (`scope: 'account'`): the same in
   * every chat between us, so comparing once covers them all, and marking
   * it verified carries over. Otherwise it's only for this chat.
   */
  async safetyNumbers(chatId: string) {
    const record = this.record(chatId)
    const { members } = await this.local(chatId)
    const self = members.find((m) => m.memberId === record.selfId)
    const verified = new Set(this.contactsKept().verified)
    return members
      .filter((m) => m.identity && m.memberId !== record.selfId)
      .map((m) => {
        const both = self?.account && m.account ? [self.account, m.account] : null
        return {
          memberId: m.memberId,
          number: both
            ? safetyNumber(both[0], both[1])
            : safetyNumber(this.identity(chatId).public, m.identity!),
          scope: both ? ('account' as const) : ('chat' as const),
          verified: Boolean(both && verified.has(fingerprint(both[1]))),
          warning: record.warnings?.[m.memberId] ?? null,
        }
      })
  }

  /** After comparing an account-wide safety number: remembered for every chat with them. */
  async markVerified(chatId: string, memberId: string, verified = true) {
    const { members } = await this.local(chatId)
    const self = members.find((m) => m.memberId === this.record(chatId).selfId)
    const account = members.find((m) => m.memberId === memberId)?.account
    if (!account || !self?.account) throw new Error('This number is only for this chat.')
    const id = fingerprint(account)
    await this.vault.update<Contacts>(CONTACTS, (current) => {
      const kept = current ?? { pins: {}, verified: [] }
      const rest = kept.verified.filter((v) => v !== id)
      return { ...kept, verified: verified ? [...rest, id] : rest }
    })
  }

  /**
   * Goes ahead with someone's new keys after a warning: they're who we know
   * now, and a held invitation goes out.
   */
  async acceptKeyChange(chatId: string, memberId: string) {
    const warning = this.record(chatId).warnings?.[memberId]
    if (!warning) return
    if (warning.account === 'mixed') throw new Error("These keys can't be used.")
    const { account } = warning
    if (account) {
      await this.vault.update<Contacts>(CONTACTS, (current) => {
        const kept = current ?? { pins: {}, verified: [] }
        const pins = { ...kept.pins }
        for (const key of warning.pins) pins[key] = account
        return { ...kept, pins }
      })
    }
    await this.updateRecord(chatId, (record) => {
      const { [memberId]: accepted, ...warnings } = record.warnings ?? {}
      return {
        ...record,
        warnings,
        invited: record.invited.map((i) =>
          i.memberId === memberId ? { ...i, held: undefined } : i
        ),
      }
    })
    if (this.record(chatId).invited.some((i) => i.memberId === memberId)) {
      await this.invite(chatId, true)
    }
  }

  private contactsKept(): Contacts {
    return this.vault.get<Contacts>(CONTACTS) ?? { pins: {}, verified: [] }
  }

  /** Remembers which account these addresses or cards led to, where we didn't know yet. */
  private async pinContacts(keys: string[], account: string) {
    if (keys.every((key) => this.contactsKept().pins[key])) return
    await this.vault.update<Contacts>(CONTACTS, (current) => {
      const kept = current ?? { pins: {}, verified: [] }
      const pins = { ...kept.pins }
      for (const key of keys) pins[key] ??= account
      return { ...kept, pins }
    })
  }

  private async warn(chatId: string, memberId: string, warning: KeyWarning) {
    await this.updateRecord(chatId, (record) =>
      record.warnings?.[memberId]
        ? record
        : { ...record, warnings: { ...record.warnings, [memberId]: warning } }
    )
  }

  /** We write under our account's name here, so it vouches for us (see VouchEntry). */
  private vouches(chatId: string) {
    const { name, separate } = this.record(chatId)
    return name === null && !separate
  }

  private ourVouch(chatId: string) {
    const { selfId } = this.record(chatId)
    return vouchEntry(chatId, selfId, this.identity(chatId), this.options.account.identity)
  }

  /* ---------------------------------- Local --------------------------------- */

  private identity(chatId: string) {
    let identity = this.identities.get(chatId)
    if (!identity) {
      identity = chatIdentity(this.options.account.identity.secrets, chatId)
      this.identities.set(chatId, identity)
    }
    return identity
  }

  private async existing(chatId: string) {
    const cached = this.chats.get(chatId)
    if (cached) return cached
    const stored = await this.options.store.get<LocalChat>(`local/${chatId}`)
    if (stored) this.chats.set(chatId, stored)
    return stored
  }

  private async local(chatId: string): Promise<LocalChat> {
    const existing = await this.existing(chatId)
    if (existing) return existing
    const { registration, secrets } = generateDevice(this.identity(chatId), ONE_TIME_KEYS)
    const local: LocalChat = {
      box: {
        id: registration.deviceId,
        send: toB64(randomBytes(32)),
        read: toB64(randomBytes(32)),
      },
      secrets,
      announced: false,
      peers: {},
      unsaved: [],
      syncs: [],
      after: 0,
      members: membersOf(this.record(chatId).charter),
      // Groups start quiet on each phone; opening one asks (see `askNotifications`).
      ...(isGroup(this.record(chatId).charter) && { notify: 'off' as const }),
    }
    // The public half goes out when announced; kept until then.
    const bundle: DeviceBundle = {
      deviceId: registration.deviceId,
      identity: this.identity(chatId).public,
      cert: registration.cert,
      spk: registration.spk,
      pqLastResort: registration.pqLastResort,
    }
    const oneTime = packKeys(registration.oneTime!)
    await this.options.store.put(`bundle/${chatId}`, { bundle: JSON.stringify(bundle), oneTime })
    await this.saveLocal(chatId, local)
    return local
  }

  private saveLocal(chatId: string, local: LocalChat) {
    this.chats.set(chatId, local)
    return this.options.store.put(`local/${chatId}`, local)
  }

  private device(chatId: string, local: LocalChat): LocalDevice {
    return { identity: this.identity(chatId), deviceId: local.box.id, secrets: local.secrets }
  }

  /** Our mailboxes, for reading and watching. */
  async boxes() {
    const boxes: { id: string; read: string; chatId: string }[] = []
    for (const { chatId } of this.vault.list<ChatRecord>('chat/')) {
      const local = await this.existing(chatId)
      if (local?.announced && !local.retired) {
        boxes.push({ id: local.box.id, read: local.box.read, chatId })
      }
    }
    return boxes
  }

  /* ---------------------------------- Board --------------------------------- */

  /** Board number `epoch` of this chat; unset, the newest we have the secret of. */
  private keys(chatId: string, epoch?: number) {
    const record = this.record(chatId)
    return boardKeys(boardSecrets(record)[epoch ?? latestEpoch(record)])
  }

  /** Posts to board number `epoch`; unset, the newest we know of. */
  private async postToBoard(chatId: string, entry: BoardEntry, epoch?: number) {
    const { boardId, boardToken, boardKey } = this.keys(chatId, epoch)
    const post = { id: boardId, token: boardToken, ref: newRef() }
    const body = await sealItem(boardKey, boardId, entry)
    try {
      await this.options.anonymous('board/post', { ...post, body })
    } catch (error) {
      // A busy board: past its free entries, each one costs a pass.
      if (statusOf(error) !== 402) throw error
      await this.spend((pass) => this.options.anonymous('board/post', { ...post, body, pass }))
    }
  }

  /**
   * Learns who joined, and which mailboxes they have now. A group that
   * moved boards is followed from board to board, as far as we have their
   * secrets; on each, nothing after its 'moved' counts.
   */
  private async readBoard(chatId: string) {
    const { charter } = this.record(chatId)
    const local = await this.local(chatId)
    let read = false
    for (;;) {
      const epoch = local.epoch ?? 0
      if (!local.closed) {
        const { boardId, boardToken, boardKey } = this.keys(chatId, epoch)
        const { entries } = await this.options.anonymous<{
          entries: { id: number; body: string }[]
        }>('board/read', { id: boardId, token: boardToken, after: local.after })
        read ||= entries.length > 0
        for (const { id, body } of entries) {
          local.after = Math.max(local.after, id)
          let entry: BoardEntry
          try {
            entry = await openItem<BoardEntry>(boardKey, boardId, body)
          } catch {
            continue
          }
          const pin = this.record(chatId).pins[entry?.memberId]
          // Our other browsers saw someone else in this place first.
          if (entry?.type === 'join' && pin && pin !== fingerprint(entry.identity)) continue
          if (entry?.type === 'control') {
            local.group ??= initialGroup(charter)
            const applied = applyControl(chatId, charter, local.members, local.group, entry)
            if (applied && entry.act === 'moved') {
              local.closed = true
              break
            }
          } else applyEntry(chatId, charter, local.members, entry, epoch)
        }
      }
      // On to the next board, if this one moved and we were given its secret.
      const next = boardSecrets(this.record(chatId))[epoch + 1]
      const move = local.group?.moves?.[epoch]
      if (!local.closed || !next || !move || boardKeys(next).boardId !== move.boardId) break
      Object.assign(local, { epoch: epoch + 1, after: 0, closed: false })
      read = true
    }
    if (!read) {
      await this.keepUp(chatId)
      return local
    }
    await this.saveLocal(chatId, local)
    if (local.group) await this.settleControl(chatId, local.group)
    const unpinned = local.members.filter(
      (m) => m.identity && !this.record(chatId).pins[m.memberId]
    )
    if (unpinned.length) {
      await this.updateRecord(chatId, (record) => {
        const pins = { ...record.pins }
        for (const m of unpinned) pins[m.memberId] ??= fingerprint(m.identity!)
        return { ...record, pins }
      })
    }
    await this.checkAccounts(chatId, local.members)
    // Chats joined before vouches existed: ours goes up once.
    if (local.announced && !local.vouched && this.vouches(chatId)) {
      const self = local.members.find((m) => m.memberId === this.record(chatId).selfId)
      if (self?.identity && !self.account) await this.postToBoard(chatId, this.ourVouch(chatId))
      local.vouched = true
      await this.saveLocal(chatId, local)
    }
    await this.keepUp(chatId)
    return local
  }

  /* ------------------------------ Moving boards ----------------------------- */

  /** Chats this client is moving to a new board right now, so it doesn't start twice. */
  private readonly keepingUp = new Set<string>()

  /**
   * After reading a group's board: moves it to a new one if someone left or
   * was removed and it's ours to do, hands out the secret of a board we
   * moved it to, gives our mailbox a new send token on a new board, and
   * retires the old token once everyone still in has moved.
   */
  private async keepUp(chatId: string) {
    const record = this.record(chatId)
    if (!isGroup(record.charter) || record.over || this.keepingUp.has(chatId)) return
    this.keepingUp.add(chatId)
    try {
      const local = await this.local(chatId)
      const group = local.group
      const epoch = local.epoch ?? 0
      const move = group?.moves?.[epoch]
      if (local.closed && move?.by === record.selfId && latestEpoch(record) === epoch) {
        // We moved it but never handed the secret out (closed, say): again.
        const secret = nextBoardSecret(this.identity(chatId).secrets, chatId, move.n)
        if (boardKeys(secret).boardId === move.boardId) await this.handOverBoard(chatId, secret)
      } else if (group && !local.closed && rotatorOf(group) === record.selfId) {
        await this.moveBoard(chatId)
      }
      await this.moveBox(chatId)
      await this.retireOldSend(chatId)
    } finally {
      this.keepingUp.delete(chatId)
    }
  }

  /**
   * Moves the group to a new board: makes it, closes the current one with a
   * 'moved' entry naming it, and gives its secret to everyone still in. If
   * someone else's change took the entry's place first, tries on top of it.
   */
  private async moveBoard(chatId: string) {
    for (let attempt = 0; attempt < CONTROL_TRIES; attempt++) {
      const record = this.record(chatId)
      const local = await this.local(chatId)
      const group = local.group
      const epoch = local.epoch ?? 0
      if (!group || record.over || local.closed || rotatorOf(group) !== record.selfId) return
      const { secrets } = this.identity(chatId)
      const n = group.n + 1
      const secret = nextBoardSecret(secrets, chatId, n)
      const { boardId, boardToken } = boardKeys(secret)
      await this.spend((pass) =>
        this.options.anonymous('board/create', { id: boardId, token: boardToken, pass })
      )
      const entry = controlEntry(chatId, record.selfId, secrets, n, 'moved', boardId)
      await this.postToBoard(chatId, entry, epoch)
      const after = await this.readBoard(chatId)
      const move = after.group?.moves?.[epoch]
      if (move?.by === record.selfId && move.boardId === boardId) {
        await this.handOverBoard(chatId, secret)
        return
      }
      if (move) return // the owner moved it instead
    }
  }

  /**
   * Keeps the secret of the board we moved the group to, gives it to
   * everyone still in (each of their browsers), and follows it there.
   */
  private async handOverBoard(chatId: string, secret: Uint8Array) {
    const local = await this.local(chatId)
    const epoch = local.epoch ?? 0
    const move = local.group?.moves?.[epoch]
    if (!move) return
    await this.updateRecord(chatId, (current) =>
      latestEpoch(current) === epoch
        ? { ...current, boards: [...(current.boards ?? []), toB64(secret)] }
        : current
    )
    await this.deliver(chatId, this.boardPayload(chatId, move.n, toB64(secret)))
    await this.readBoard(chatId)
  }

  /**
   * A board secret from whoever moved the group (`sender`). Kept only if
   * it's for the move after the newest board we have, by them, and its
   * board is the one their signed 'moved' entry names.
   */
  private async adoptBoard(chatId: string, sender: string, payload: ChatPayload) {
    const { n, secret } = payload.board!
    let local: LocalChat
    try {
      local = await this.readBoard(chatId)
    } catch {
      return
    }
    const epoch = latestEpoch(this.record(chatId))
    const move = local.group?.moves?.[epoch]
    if (!move || move.n !== n || move.by !== sender) return
    if (boardKeys(fromB64(secret)).boardId !== move.boardId) return
    await this.updateRecord(chatId, (current) =>
      latestEpoch(current) === epoch
        ? { ...current, boards: [...(current.boards ?? []), secret] }
        : current
    )
    await this.readBoard(chatId)
  }

  /**
   * On a new board, our mailbox gets a new send token, so whoever left or
   * was removed (who knew the old one) can't write to it or take its keys.
   * The old one keeps working until the others have the new one (see
   * `retireOldSend`). Safe to run again after a failure.
   */
  private async moveBox(chatId: string) {
    const record = this.record(chatId)
    let local = await this.local(chatId)
    const epoch = local.epoch ?? 0
    if (!local.announced || local.retired || record.over) return
    if ((local.boxEpoch ?? 0) >= epoch) return
    const send = local.nextSend ?? toB64(randomBytes(32))
    if (!local.nextSend) await this.saveLocal(chatId, (local = { ...local, nextSend: send }))
    const { id, read } = local.box
    await this.options.anonymous('mailbox/rekey', { id, read, send, keepOld: true })
    const { secrets } = this.identity(chatId)
    await this.postToBoard(
      chatId,
      boxEntry(chatId, record.selfId, secrets, { id, send }, false, epoch),
      epoch
    )
    const current = { ...(await this.local(chatId)) }
    delete current.nextSend
    await this.saveLocal(chatId, {
      ...current,
      box: { ...current.box, send },
      boxEpoch: epoch,
      rekeyedAt: this.now(),
    })
    // Notifications: the ring key comes from the new board now.
    const token = this.notified.get(chatId)
    if (token) await this.sendNotifications([chatId], token)
  }

  /**
   * Stops our mailbox's old send token from working once everyone still in
   * the group lists a mailbox on our board (so they read our new token
   * there), or after OLD_SEND_MS for anyone who never comes back.
   */
  private async retireOldSend(chatId: string) {
    const local = await this.local(chatId)
    if (!local.rekeyedAt || local.retired) return
    const control = this.control(chatId)
    const epoch = local.boxEpoch ?? 0
    const moved = local.members
      .filter((m) => m.identity && m.boxes.length && isIn(control, m.memberId))
      .every((m) => m.boxes.some((b) => (b.epoch ?? 0) >= epoch))
    if (!moved && this.now() - local.rekeyedAt < OLD_SEND_MS) return
    const { id, read, send } = local.box
    await this.options.anonymous('mailbox/rekey', { id, read, send, keepOld: false })
    const current = { ...(await this.local(chatId)) }
    delete current.rekeyedAt
    await this.saveLocal(chatId, current)
  }

  /**
   * Lists this mailbox's peek key on the board, making one if need be.
   * Numbered by the time (seconds), so a key listed later always replaces
   * an earlier one: that's how a new key would take over.
   */
  private async postPeek(chatId: string) {
    const local = await this.local(chatId)
    const peek = local.peek ?? newPeekKeys()
    if (!local.peek) await this.saveLocal(chatId, { ...local, peek })
    const { selfId } = this.record(chatId)
    const secrets = this.identity(chatId).secrets
    const n = Math.floor(this.now() / 1000)
    await this.postToBoard(chatId, peekEntry(chatId, selfId, secrets, local.box.id, peek.key, n))
    await this.saveLocal(chatId, { ...(await this.local(chatId)), peek: { ...peek, posted: true } })
  }

  /**
   * Checks the accounts that vouched for members against what we know (M-A,
   * L-J): the account we invited, accounts already in the chat, and the
   * account each address or card led to before.
   */
  private async checkAccounts(chatId: string, members: Member[]) {
    const record = this.record(chatId)
    const ours = fingerprint(this.options.account.identity.public)
    const seen = new Map<string, string>()
    for (const m of members) if (m.account) seen.set(m.memberId, fingerprint(m.account))
    const fresh = [...seen].filter(([memberId]) => !record.accounts?.[memberId])
    if (fresh.length) {
      await this.updateRecord(chatId, (current) => ({
        ...current,
        accounts: { ...Object.fromEntries(fresh), ...current.accounts },
      }))
    }
    for (const [memberId, account] of seen) {
      if (memberId === record.selfId) continue
      const invited = record.invited.find((i) => i.memberId === memberId)
      // The creator's account came with the invitation: anyone else with it took a place.
      const shared =
        memberId !== record.charter.creator.memberId &&
        [...seen].some(([other, a]) => other !== memberId && a === account)
      if (record.accounts?.[memberId] && record.accounts[memberId] !== account) continue
      if (shared || account === ours) {
        // Two places held by one account: likely someone took another's place.
        await this.warn(chatId, memberId, { kind: 'changed', pins: [], account })
      } else if (invited?.account && invited.account !== account) {
        await this.warn(chatId, memberId, { kind: 'changed', pins: [], account })
      } else if (invited?.account) {
        // They hold the keys we invited: now we know this address or card is theirs.
        await this.pinContacts([pinKeyOf(invited)], account)
      }
    }
  }

  /**
   * Gives this browser a mailbox in the chat, lists it for the others, and
   * asks them for anything it missed. Safe to run again after a failure.
   *
   * Someone invited only does this once they've written. Until then the
   * inviter can't tell whether their address even has an account.
   */
  private async announce(chatId: string) {
    const local = await this.local(chatId)
    if (local.announced) return
    const record = this.record(chatId)
    const wrote = this.messages(chatId).some((m) => m.memberId === record.selfId)
    if (record.joinKey && !wrote) return
    const identity = this.identity(chatId)
    const keys = await this.options.store.get<object>(`bundle/${chatId}`)
    await this.spend((pass) =>
      this.options.anonymous('mailbox/create', {
        ...local.box,
        pass,
        ...keys,
      })
    )
    if (record.joinKey && !record.pins[record.selfId]) {
      await this.postToBoard(
        chatId,
        joinEntry(chatId, record.selfId, identity.public, record.joinKey)
      )
    }
    if (this.vouches(chatId) && !local.vouched) {
      await this.postToBoard(chatId, this.ourVouch(chatId))
      await this.saveLocal(chatId, { ...(await this.local(chatId)), vouched: true })
    }
    const { id, send } = local.box
    // Listed on the newest board, where the group is now.
    const epoch = latestEpoch(record)
    const entry = boxEntry(chatId, record.selfId, identity.secrets, { id, send }, false, epoch)
    await this.postToBoard(chatId, entry, epoch)
    await this.saveLocal(chatId, { ...(await this.local(chatId)), boxEpoch: epoch })
    await this.postPeek(chatId)
    await this.readBoard(chatId)
    const known = this.messages(chatId)
      .slice(-MAX_SYNC)
      .map((m) => m.payload.ref)
    await this.deliver(chatId, this.payload(chatId, 'sync', known.join(' ')))
    await this.saveLocal(chatId, { ...(await this.local(chatId)), announced: true })
  }

  /* --------------------------------- Groups -------------------------------- */

  /**
   * Keeps the newest group state any of our browsers applied, and acts on
   * it: once we're out (or the group was deleted) this browser's mailbox
   * goes, so nothing more arrives, and a deleted group is emptied.
   */
  private async settleControl(chatId: string, group: GroupState) {
    const record = this.record(chatId)
    if ((record.control?.n ?? 0) < group.n) {
      await this.updateRecord(chatId, (current) =>
        (current.control?.n ?? 0) >= group.n ? current : { ...current, control: { ...group } }
      )
    }
    const control = this.control(chatId)
    const gone = control.gone[record.selfId]
    const over = control.ended ? 'ended' : gone
    if (!over) return
    if (!this.record(chatId).over || (over === 'ended' && !isHidden(this.record(chatId)))) {
      await this.updateRecord(chatId, (current) =>
        current.over === over || current.over === 'forgotten' ? current : { ...current, over }
      )
    }
    if (over === 'ended') await this.wipe(chatId)
    await this.retire(chatId)
  }

  /** Empties every message here, pictures included, and the group's name and photo. */
  private async wipe(chatId: string) {
    const left = this.vault
      .list<ChatMessage>(`message/${chatId}/`)
      .filter((m) => hasContent(m) && m.payload.type !== 'sync')
    await this.erase(left)
    if (this.record(chatId).group) {
      await this.updateRecord(chatId, ({ group: _, ...record }) => record)
    }
  }

  /** Takes this browser's mailbox out of a chat we're no longer in. */
  private async retire(chatId: string) {
    const local = await this.existing(chatId)
    if (!local || local.retired) return
    if (local.announced) {
      const { id, read } = local.box
      await this.options.anonymous('mailbox/remove', { boxes: [{ id, read }] })
    }
    await this.saveLocal(chatId, { ...(await this.local(chatId)), retired: true })
  }

  /**
   * Makes a change to the group (see ControlEntry), after checking the rules
   * allow it as things stand. If someone else's change got there first, the
   * board is read again and it's tried on top of theirs.
   */
  private async changeGroup(chatId: string, act: ControlAct, target = '') {
    const record = this.record(chatId)
    if (!isGroup(record.charter)) throw new Error('Only group chats have this.')
    if (record.over) throw new Error("You're no longer in this group.")
    const { selfId } = record
    const secrets = this.identity(chatId).secrets
    // Someone invited who hasn't written yet has no identity here: joining comes first.
    if (record.joinKey && !record.pins[selfId]) {
      await this.postToBoard(
        chatId,
        joinEntry(chatId, selfId, this.identity(chatId).public, record.joinKey)
      )
    }
    for (let attempt = 0; attempt < CONTROL_TRIES; attempt++) {
      let local = await this.readBoard(chatId)
      // The group moved boards: its new secret may be waiting in our mailbox.
      if (local.closed) {
        await this.receive()
        local = await this.readBoard(chatId)
      }
      if (local.closed) throw new Error('This group is moving to new keys. Try again in a moment.')
      const group = local.group ?? initialGroup(record.charter)
      const joined = (id: string) => Boolean(local.members.find((m) => m.memberId === id)?.identity)
      if (!controlAllowed(group, selfId, act, target, joined)) {
        throw new Error("That can't be done in this group now.")
      }
      const entry = controlEntry(chatId, selfId, secrets, group.n + 1, act, target)
      await this.postToBoard(chatId, entry, local.epoch ?? 0)
      const after = await this.readBoard(chatId)
      if ((after.group?.n ?? 0) >= entry.n && this.applied(after.group!, act, selfId, target)) {
        return
      }
    }
    throw new Error('The group changed while saving. Please try again.')
  }

  /** Whether `group` shows the change `act` made. */
  private applied(group: GroupState, act: ControlAct, actor: string, target: string) {
    switch (act) {
      case 'owner':
        return group.owner === target
      case 'admin':
        return group.admins.includes(target)
      case 'unadmin':
        return !group.admins.includes(target) && group.owner !== target
      case 'remove':
        return group.gone[target] === 'removed'
      case 'leave':
        return group.gone[actor] === 'left'
      case 'end':
        return group.ended
      case 'moved':
        return group.moves?.at(-1)?.by === actor
    }
  }

  /** Hands the group to someone else who has joined. We stay on as an admin. */
  makeOwner(chatId: string, memberId: string) {
    return this.changeGroup(chatId, 'owner', memberId)
  }

  /** Owner only. */
  setAdmin(chatId: string, memberId: string, admin: boolean) {
    return this.changeGroup(chatId, admin ? 'admin' : 'unadmin', memberId)
  }

  /** The owner can remove anyone else; admins only people who aren't the owner or admins. */
  removeMember(chatId: string, memberId: string) {
    return this.changeGroup(chatId, 'remove', memberId)
  }

  /** Anyone but the owner. The messages so far stay here. */
  leaveGroup(chatId: string) {
    return this.changeGroup(chatId, 'leave')
  }

  /** Owner only: the group is emptied and goes from everyone's chat list. */
  deleteGroup(chatId: string) {
    return this.changeGroup(chatId, 'end')
  }

  /**
   * Empties a chat here and drops it from the list, for a group we're no
   * longer in. Tells nobody.
   */
  async forget(chatId: string) {
    const record = this.record(chatId)
    if (!record.over) throw new Error('Leave the group first.')
    await this.wipe(chatId)
    await this.updateRecord(chatId, (current) => ({ ...current, over: 'forgotten' }))
    await this.retire(chatId)
  }

  /** Any member can name the group, or (`null`) take the name away. */
  async renameGroup(chatId: string, name: string | null) {
    const group = this.group(chatId)
    if (!group?.canRename) throw new Error("You can't rename this chat.")
    const chosen = name === null ? '' : cleanName(name)
    if (name !== null && !chosen) throw new Error('Enter a name.')
    const payload = { ...this.payload(chatId, 'group', chosen), set: 'name' as const }
    return this.sendPayload(chatId, payload)
  }

  /** The owner and admins can change the group's photo, or (`null`) remove it. */
  async setGroupPhoto(chatId: string, photo: Photo | null) {
    const group = this.group(chatId)
    if (!group?.canSetPhoto) throw new Error('Only the owner and admins can change the photo.')
    checkOutgoingPhoto(photo)
    const payload = { ...this.payload(chatId, 'group', ''), set: 'photo' as const, photo }
    return this.sendPayload(chatId, payload)
  }

  /**
   * Whether `memberId` was allowed to send `payload` (a group change, or a
   * delete of someone else's message). If not as far as we know, the board
   * may have news (a new admin, say), so it's read once before saying no.
   */
  private async allowed(chatId: string, memberId: string, payload: ChatPayload) {
    const check = () => {
      const record = this.record(chatId)
      if (!isGroup(record.charter)) return false
      const control = this.control(chatId)
      if (payload.type === 'group' && payload.set === 'name') return isIn(control, memberId)
      return canModerate(control, memberId)
    }
    if (check()) return true
    // Someone else's browser applying it already would have read it; ours may not have yet.
    if (!(await this.existing(chatId))) return false
    try {
      await this.readBoard(chatId)
    } catch {
      return false
    }
    return check()
  }

  /** Keeps the newest name or photo a group change sets. */
  private async applyGroupChange(chatId: string, { payload }: ChatMessage) {
    const field = payload.set
    if (!field) return
    const at = payload.sentAt
    await this.updateRecord(chatId, (record) => {
      const info: GroupInfo = record.group ?? { name: null, photo: null }
      const current = field === 'name' ? info.nameAt : info.photoAt
      if (current && current >= at) return record
      const next: GroupInfo =
        field === 'name'
          ? { ...info, name: payload.body || null, nameAt: at }
          : { ...info, photo: payload.photo ?? null, photoAt: at }
      return { ...record, group: next }
    })
  }

  /* ------------------------------ Profile picture ---------------------------- */

  /** Ours, or null. */
  avatar(): Photo | null {
    return this.vault.get<Avatar>(AVATAR)?.photo ?? null
  }

  /**
   * Sets (or, with null, removes) our profile picture. People see it with
   * our next message in each chat where we write under our account name,
   * the way a new name travels. Never in a chat under another name: it
   * would show who's behind it.
   */
  async setAvatar(photo: Photo | null) {
    checkOutgoingPhoto(photo)
    await this.vault.update<Avatar>(AVATAR, () => ({
      photo,
      at: new Date(this.now()).toISOString(),
    }))
  }

  /**
   * Saves our profile picture as a message to go out here (returning its
   * name), if it changed since it last did. Older ones of ours are emptied:
   * only the newest counts.
   */
  private async queueAvatar(chatId: string) {
    const avatar = this.vault.get<Avatar>(AVATAR)
    const record = this.record(chatId)
    if (!avatar || !this.vouches(chatId) || record.avatarSent === avatar.at || record.over) {
      return null
    }
    // Nothing to take back where none ever went out.
    if (!avatar.photo && !record.avatarSent) return null
    const payload = { ...this.payload(chatId, 'avatar', ''), photo: avatar.photo }
    const { selfId } = record
    const name = messageName(chatId, selfId, payload.ref)
    await this.vault.update<ChatMessage>(
      name,
      (current) => current ?? { memberId: selfId, payload }
    )
    const older = this.messages(chatId).filter(
      (m) =>
        m.memberId === selfId &&
        m.payload.type === 'avatar' &&
        m.payload.ref !== payload.ref &&
        m.payload.photo
    )
    await this.vault.replace(
      older.map((m) => ({
        name: messageName(chatId, selfId, m.payload.ref),
        value: { ...m, payload: { ...m.payload, photo: null } },
      }))
    )
    await this.updateRecord(chatId, (current) => ({ ...current, avatarSent: avatar.at }))
    return name
  }

  /* --------------------------------- Sending -------------------------------- */

  private payload(
    chatId: string,
    type: ChatPayload['type'],
    body: string,
    ref = newRef(),
    ttl: Retention = null
  ): ChatPayload {
    const { name, card } = this.record(chatId)
    return {
      v: 1,
      type,
      chatId,
      ref,
      sentAt: new Date(this.now()).toISOString(),
      body,
      ttl,
      name: cleanName(name ?? this.options.accountName),
      card: name === null ? card : null,
    }
  }

  /**
   * Creates the chat and sends its first message: `text`, or `image` with
   * `text` as its caption. `name` null: account name. `retention` is for
   * that message, `chatRetention` for all of ours here.
   *
   * With `video`, nothing is sent yet: the video follows by `reserveVideo`,
   * `uploadVideo` and `sendVideo` (with `text` as its caption), and sending
   * it invites everyone, the video inside the invitation. Until then nobody
   * hears of the chat.
   */
  async start(
    recipients: Recipient[],
    name: string | null,
    text: string,
    {
      retention,
      chatRetention,
      image,
      video,
      preview,
    }: {
      retention?: Retention
      chatRetention?: Retention
      image?: OutgoingImage
      video?: boolean
      /** For a text: what its first link shows (see `send`). */
      preview?: LinkPreview
    } = {}
  ) {
    if (!recipients.length || recipients.length > MAX_INVITED) {
      throw new Error('Check the recipients and try again.')
    }
    const chosen = name === null ? null : cleanName(name)
    if (chosen === '') throw new Error('Enter a name.')
    if (image) checkImage(image, text)
    else if (video) {
      if (text.length > MAX_MESSAGE_LENGTH) throw new Error('That message is too long.')
    } else checkText(text)
    // Uploaded before the chat exists: if this fails, there's no empty chat left behind.
    const ttl =
      retention !== undefined
        ? retention
        : chatRetention !== undefined
          ? chatRetention
          : this.defaultRetention()
    const uploaded = image && (await this.uploadImage(image, ttl))
    const card = chosen === null ? await this.takeCard() : null

    const secret = newChatSecret()
    const keys = chatKeys(secret)
    const identity = this.identity(keys.chatId)
    const { charter, invitees } = createCharter(keys.chatId, identity, recipients.length)
    const now = new Date(this.now()).toISOString()
    await this.spend((pass) =>
      this.options.anonymous('board/create', { id: keys.boardId, token: keys.boardToken, pass })
    )
    await this.vault.update<ChatRecord>(`chat/${keys.chatId}`, () => ({
      chatId: keys.chatId,
      secret: toB64(secret),
      charter,
      selfId: charter.creator.memberId,
      joinKey: null,
      createdAt: now,
      name: chosen,
      retention: chatRetention,
      separate: chosen !== null,
      card,
      readAt: now,
      invited: recipients.map((r, i) => ({ ...r, memberId: invitees[i].memberId, devices: [] })),
      pins: { [charter.creator.memberId]: fingerprint(identity.public) },
    }))
    // Needed to invite again later; only our own browsers can read them.
    await this.vault.update(`places/${keys.chatId}`, () => invitees)
    if (uploaded) await this.sendUploaded(keys.chatId, uploaded, text, newRef(), ttl)
    else if (!video) await this.send(keys.chatId, text, newRef(), retention, preview)
    return keys.chatId
  }

  /**
   * Saved first, then delivered: retrying with the same `ref` is safe.
   * `retention` is for this message only; unset follows the chat's setting.
   * `preview` goes along only if it's for a link in `text`, cleaned the way
   * readers will clean it.
   */
  async send(
    chatId: string,
    text: string,
    ref = newRef(),
    retention?: Retention,
    preview?: LinkPreview
  ) {
    checkText(text)
    const ttl = retention === undefined ? this.retention(chatId) : retention
    const payload = this.payload(chatId, 'text', text, ref, ttl)
    const checked = preview && checkPreview(preview, text)
    if (checked) payload.preview = checked
    return this.sendPayload(chatId, payload)
  }

  /**
   * Seals the image once and uploads it for the whole chat, keeps it in our
   * vault, then sends everyone the key. Retrying with the same `ref` doesn't
   * upload it again.
   */
  async sendImage(
    chatId: string,
    image: OutgoingImage,
    caption = '',
    ref = newRef(),
    retention?: Retention
  ) {
    checkImage(image, caption)
    const { selfId } = this.record(chatId)
    const existing = this.vault.get<ChatMessage>(messageName(chatId, selfId, ref))
    if (existing) return this.sendPayload(chatId, existing.payload)

    const ttl = retention === undefined ? this.retention(chatId) : retention
    const uploaded = await this.uploadImage(image, ttl)
    return this.sendUploaded(chatId, uploaded, caption, ref, ttl)
  }

  /** Seals the image for the whole chat and puts it where members can fetch it. */
  private async uploadImage(image: OutgoingImage, ttl: Retention) {
    const { key, hash, sealed } = await sealBytes(image.bytes)
    const id = toB64(randomBytes(16))
    const token = toB64(randomBytes(32))
    // Nobody needs it after the message itself is gone.
    const days = ttl ? Math.min(IMAGE_DAYS, Math.max(1, Math.ceil(ttl / 86_400))) : IMAGE_DAYS
    await this.spend((pass) =>
      this.options.anonymous('blob/put', { pass, id, token, body: toB64(sealed), days })
    )
    const { mime, width, height, bytes } = image
    const ref: ImageRef = { id, token, key, hash, mime, width, height, bytes: bytes.length }
    return { bytes, ref }
  }

  /** Keeps our copy in the vault, then tells everyone where the image is. */
  private async sendUploaded(
    chatId: string,
    uploaded: { bytes: Uint8Array; ref: ImageRef },
    caption: string,
    ref: string,
    ttl: Retention
  ) {
    const { selfId } = this.record(chatId)
    await this.vault.putBlob(imageName(chatId, selfId, ref), uploaded.bytes)
    const payload: ChatPayload = {
      ...this.payload(chatId, 'image', caption, ref, ttl),
      image: uploaded.ref,
    }
    return this.sendPayload(chatId, payload, 'saved')
  }

  /* -------------------------------- Videos -------------------------------- */

  /**
   * Starts sending a video: spends one pass to put up its poster and say
   * how many parts follow. Run under the chat lock; the parts then go up
   * with `uploadVideo` outside it, and `sendVideo` tells the chat.
   */
  async reserveVideo(
    chatId: string,
    video: OutgoingVideo,
    caption = '',
    ref = newRef(),
    retention?: Retention
  ): Promise<VideoUpload> {
    checkVideo(video, caption)
    this.record(chatId) // a chat we're in
    const ttl = retention === undefined ? this.retention(chatId) : retention
    const key = newVideoKey()
    const total = 1 + videoChunks(video.bytes).length
    const poster = await sealPart(key, 0, total, video.poster)
    const id = toB64(randomBytes(16))
    const token = toB64(randomBytes(32))
    const days = ttl ? Math.min(IMAGE_DAYS, Math.max(1, Math.ceil(ttl / 86_400))) : IMAGE_DAYS
    await this.spend((pass) =>
      this.options.anonymous('blob/put', {
        pass,
        id,
        token,
        body: toB64(poster.sealed),
        days,
        parts: total,
      })
    )
    const hashes = [poster.hash]
    return {
      ...{ chatId, ref, caption, ttl, video, id, token, key, hashes },
      sent: new Set([0]),
      kept: new Set<number>(),
    }
  }

  /**
   * Seals and uploads the rest of a video, part by part, and keeps our own
   * copy in the vault. It touches no sessions or passes, so it runs outside
   * the chat lock. Parts already up are skipped; a part that fails is tried
   * again a couple of times, then the error is thrown for "Tap to retry".
   */
  async uploadVideo(upload: VideoUpload, onProgress?: PartProgress, signal?: AbortSignal) {
    const { chatId, ref, key, video } = upload
    const { selfId } = this.record(chatId)
    const chunks = videoChunks(video.bytes)
    const total = 1 + chunks.length
    const bytesOf = (part: number) => (part === 0 ? video.poster : chunks[part - 1])
    const finished = () => [...upload.kept].filter((part) => upload.sent.has(part)).length
    onProgress?.(finished(), total)
    for (let part = 0; part < total; part++) {
      for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted()
        try {
          if (!upload.sent.has(part)) {
            const { hash, sealed } = await sealPart(key, part, total, bytesOf(part))
            upload.hashes[part] = hash
            await this.options.anonymous('blob/part', {
              id: upload.id,
              token: upload.token,
              idx: part,
              body: toB64(sealed),
            })
            upload.sent.add(part)
          }
          if (!upload.kept.has(part)) {
            const name = videoName(chatId, selfId, ref, part)
            await this.vault.putBlob(name, bytesOf(part), { cache: part === 0 })
            upload.kept.add(part)
          }
          break
        } catch (error) {
          if (attempt >= PART_TRIES || !retryable(error) || signal?.aborted) throw error
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
        }
      }
      onProgress?.(finished(), total)
    }
  }

  /** Tells the chat about an uploaded video. Run under the chat lock. */
  async sendVideo(upload: VideoUpload) {
    const { chatId, ref, caption, ttl, video, id, token, key, hashes } = upload
    const { selfId } = this.record(chatId)
    const existing = this.vault.get<ChatMessage>(messageName(chatId, selfId, ref))
    if (existing) return this.sendPayload(chatId, existing.payload)
    const total = 1 + videoChunks(video.bytes).length
    if (hashes.filter(Boolean).length !== total) throw new Error("The video isn't uploaded yet.")
    const { width, height, duration } = video
    const videoRef: VideoRef = {
      id,
      token,
      key,
      parts: hashes,
      mime: 'video/mp4',
      width,
      height,
      duration,
      bytes: video.bytes.length,
    }
    const payload: ChatPayload = {
      ...this.payload(chatId, 'video', caption, ref, ttl),
      video: videoRef,
    }
    return this.sendPayload(chatId, payload, 'saved')
  }

  private async sendPayload(chatId: string, payload: ChatPayload, imageState?: ImageState) {
    const record = this.record(chatId)
    if (record.over) throw new Error("You're no longer in this group.")
    const { selfId } = record
    // A new profile picture of ours goes out just before what we write.
    const avatar = isContent(payload) ? await this.queueAvatar(chatId) : null
    const name = messageName(chatId, selfId, payload.ref)
    const saved = await this.vault.update<ChatMessage>(
      name,
      (current) => current ?? { memberId: selfId, payload, ...(imageState && { imageState }) }
    )
    const names = avatar ? [avatar, name] : [name]
    const others = await this.pending()
    await this.options.store.put('pending', [
      ...others.filter((p) => !names.includes(p.name)),
      ...names.map((n) => ({ chatId, name: n })),
    ])
    for (const each of names) await this.finishSending(chatId, each)
    return saved
  }

  private async pending() {
    return (await this.options.store.get<{ chatId: string; name: string }[]>('pending')) ?? []
  }

  /** Refs of our messages that haven't gone out from this browser yet. */
  async unsent() {
    const pending = await this.pending()
    return pending.map((p) => p.name.slice(p.name.lastIndexOf('/') + 1))
  }

  private async finishSending(chatId: string, name: string) {
    const message = this.vault.get<ChatMessage>(name)!
    if (message.payload.type === 'delete') await this.applyDelete(chatId, message)
    if (message.payload.type === 'group') await this.applyGroupChange(chatId, message)
    // Deleted or expired before it went out, or we've left: it never does.
    if (!isGone(message.payload) && !this.record(chatId).over) {
      await this.announce(chatId)
      await this.readBoard(chatId)
      await this.deliver(chatId, message.payload)
      await this.invite(chatId, true)
    }
    const pending = await this.pending()
    await this.options.store.put(
      'pending',
      pending.filter((p) => p.name !== name)
    )
  }

  /**
   * Changes our name here. `null` goes back to the account name. Nothing is
   * sent and the chat keeps no record of it: the others see the new name on
   * our next message (and on our earlier ones from then on), and telling
   * them is up to us.
   */
  async rename(chatId: string, name: string | null) {
    const chosen = name === null ? null : cleanName(name)
    if (chosen === '') throw new Error('Enter a name.')
    const { card: existing } = this.record(chatId)
    const card = chosen === null ? (existing ?? (await this.takeCard())) : existing
    await this.updateRecord(chatId, (record) =>
      record.name === chosen && record.card === card ? record : { ...record, name: chosen, card }
    )
  }

  async markRead(chatId: string) {
    const last = this.messages(chatId).at(-1)?.payload.sentAt
    if (!last) return
    await this.updateRecord(chatId, (record) =>
      record.readAt >= last ? record : { ...record, readAt: last }
    )
  }

  /** Encrypts to every known mailbox in the chat (or just `only`) and sends. */
  private async deliver(chatId: string, payload: ChatPayload, only?: string) {
    const local = await this.local(chatId)
    const messages: Outgoing['messages'] = []
    const peers = { ...local.peers }
    const record = this.record(chatId)
    const { selfId, over } = record
    if (over) return
    const secrets = boardSecrets(record)
    const { gone } = this.control(chatId)
    const sender = { memberId: selfId, secrets: this.identity(chatId).secrets }
    for (const member of local.members) {
      // Left or removed: nothing more goes to them.
      if (gone[member.memberId]) continue
      // Notifies them about something new to read, not a copy or a catch-up.
      const rings = isContent(payload) && !only && member.memberId !== selfId
      if (!member.identity) continue
      for (const box of member.boxes) {
        if (box.id === local.box.id || (only && box.id !== only)) continue
        let bundle: DeviceBundle | null = null
        if (!peers[box.id]) {
          bundle = await this.bundleOf(box, member.identity)
          if (!bundle) continue
        }
        const { record: sealed, envelope } = await sealFor(
          this.device(chatId, local),
          peers[box.id] ?? null,
          bundle,
          utf8(JSON.stringify(payload)),
          { pinned: member.identity }
        )
        peers[box.id] = sealed
        const ref = newRef()
        // Its ring key comes from the board it was last listed on.
        const boardSecret = secrets[box.epoch ?? 0] ?? secrets.at(-1)!
        const ring = rings ? ringFor(ringKey(boardSecret, box.id), ref) : toB64(randomBytes(32))
        // Only the mailbox's own phone can open a preview (see sealPeek).
        const peekKey = rings ? member.peeks?.[box.id]?.key : undefined
        const peek = peekKey
          ? await sealPeek(peekKey, box.id, ref, sender, peekOf(payload))
          : randomPeek()
        const { id, send } = box
        messages.push({ id, send, ref, body: JSON.stringify(envelope), ring, peek })
      }
    }
    if (!messages.length) return
    // The outbox first: losing an envelope after the ratchet moved on would
    // leave a gap, while sending one twice is harmless.
    const outbox = await this.outbox()
    await this.options.store.put('outbox', [...outbox, { id: newRef(), messages }])
    await this.saveLocal(chatId, { ...local, peers })
    await this.flush()
  }

  /** A mailbox's keys, if it still exists and they really are its owner's. */
  private async bundleOf(box: Box, owner: PublicIdentity) {
    try {
      const { bundle, oneTime } = await this.options.anonymous<{
        bundle: string
        oneTime: { batch: string; key: string } | null
      }>('mailbox/bundle', { id: box.id, send: box.send })
      const parsed = JSON.parse(bundle) as DeviceBundle
      if (oneTime) {
        Object.assign(parsed, JSON.parse(oneTime.key), { batches: [JSON.parse(oneTime.batch)] })
      }
      verifyBundle(parsed, owner)
      return parsed.deviceId === box.id ? parsed : null
    } catch (error) {
      // Offline or busy: fail the send, rather than skip someone.
      const status = statusOf(error)
      if (status === 404 || (error as Error).name === 'ProtocolError') return null
      throw error
    }
  }

  private async outbox() {
    return (await this.options.store.get<Outgoing[]>('outbox')) ?? []
  }

  /** Sends everything waiting, in order. */
  /**
   * Sends each mailbox its copy in a request of its own, in random order
   * and a moment apart. In one request, the server would see which
   * mailboxes share a chat (M-B).
   */
  async flush() {
    let sent = false
    for (let outbox = await this.outbox(); outbox.length; outbox = await this.outbox()) {
      const [next, ...rest] = outbox
      if (next.messages.length) {
        const index = randomBytes(1)[0] % next.messages.length
        if (sent) await new Promise((resolve) => setTimeout(resolve, this.spread()))
        const { full } = await this.options.anonymous<{ full: string[] }>('mailbox/send', {
          messages: [next.messages[index]],
        })
        sent = true
        // A full mailbox hasn't been read in ages: it will ask for what it missed.
        if (full.length) console.warn('A mailbox is full')
        const left = next.messages.filter((_, i) => i !== index)
        if (left.length) {
          await this.options.store.put('outbox', [{ ...next, messages: left }, ...rest])
          continue
        }
      }
      await this.options.store.put('outbox', rest)
    }
  }

  /** How long to wait between two mailboxes' copies (ms). */
  private spread() {
    return this.options.spread?.() ?? 50 + (randomBytes(1)[0] / 255) * 250
  }

  /* -------------------------- Disappearing messages ------------------------- */

  /** How long our messages last where a chat has no setting of its own. */
  defaultRetention(): Retention {
    return this.vault.get<{ seconds: Retention }>(DEFAULT_RETENTION)?.seconds ?? null
  }

  /** For messages sent from now on, like `setRetention`. */
  async setDefaultRetention(seconds: Retention) {
    await this.vault.update(DEFAULT_RETENTION, () => ({ seconds }))
  }

  /** How long our next message in this chat lasts. */
  retention(chatId: string): Retention {
    const { retention } = this.record(chatId)
    return retention === undefined ? this.defaultRetention() : retention
  }

  /** `undefined` goes back to the default. Other members aren't affected. */
  async setRetention(chatId: string, retention: Retention | undefined) {
    await this.updateRecord(chatId, (record) => ({ ...record, retention }))
  }

  /**
   * Ours disappears for everyone, someone else's only for us, unless
   * `forEveryone` and we own or administer the group: then it goes for
   * everyone too.
   */
  async deleteMessage(chatId: string, memberId: string, ref: string, forEveryone = false) {
    if (memberId === this.record(chatId).selfId) {
      await this.sendPayload(chatId, this.payload(chatId, 'delete', ref))
      return
    }
    if (forEveryone) {
      if (!this.group(chatId)?.can(memberId).deleteMessages) {
        throw new Error("Only the group's owner and admins can delete other people's messages.")
      }
      await this.sendPayload(chatId, { ...this.payload(chatId, 'delete', ref), of: memberId })
      return
    }
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (message && isContent(message.payload)) await this.erase([message])
  }

  /** Empties messages here (and on the server), and drops their images. */
  private async erase(messages: ChatMessage[], imageState?: ImageState) {
    await this.vault.replace(
      messages.map((m) => ({
        name: messageName(m.payload.chatId, m.memberId, m.payload.ref),
        value: { ...erased(m), ...(imageState && { imageState }) },
      }))
    )
    await this.vault.removeBlobs(messages.flatMap(blobNames))
  }

  /**
   * Erases the text that `memberId`, who sent this, wants gone. Only their
   * own messages are under their id, so it can't reach anyone else's, except
   * a group owner's or admin's delete of someone else's (`of`), checked
   * before it gets here. If the text isn't here yet, this takes its place.
   */
  private async applyDelete(chatId: string, { memberId: sender, payload }: ChatMessage) {
    const memberId = payload.of ?? sender
    const before = this.vault.get<ChatMessage>(messageName(chatId, memberId, payload.body))
    await this.vault.update<ChatMessage>(messageName(chatId, memberId, payload.body), (current) => {
      if (current && (!isContent(current.payload) || isGone(current.payload))) return current
      return erased(
        current ?? { memberId, payload: { ...payload, type: 'text', ref: payload.body } }
      )
    })
    if (before) await this.vault.removeBlobs(blobNames(before))
  }

  /** Texts, images and videos that haven't been erased yet. */
  private contents() {
    return this.vault
      .list<ChatRecord>('chat/')
      .flatMap(({ chatId }) => this.vault.list<ChatMessage>(`message/${chatId}/`))
      .filter((m) => isContent(m.payload) && (m.payload.body || m.payload.image || m.payload.video))
  }

  /** Erases what has expired, also offline. */
  async eraseExpired() {
    await this.erase(this.contents().filter((m) => isGone(m.payload)))
  }

  /** When the next message still showing disappears (ms), if any does. */
  nextExpiry() {
    let next: number | null = null
    for (const { payload } of this.contents()) {
      const expiry = expiresAt(payload)
      if (expiry !== null && !isGone(payload)) next = Math.min(next ?? expiry, expiry)
    }
    return next
  }

  /* ------------------------------- Invitations ------------------------------ */

  /**
   * Reaches people who haven't joined yet, at their account's front door.
   * With `message`, we just wrote something: send it to all their browsers.
   * Otherwise, every few minutes, look for browsers without an invitation.
   * Someone without an account has a decoy's keys until they sign up, so
   * this is the same for both.
   */
  private async invite(chatId: string, message: boolean) {
    const record = this.record(chatId)
    const places = this.vault.get<{ memberId: string; joinKey: JoinKey }[]>(`places/${chatId}`)
    if (!places) return // someone else's chat
    const missing = this.uninvited(chatId)
    const due = await this.recheckDue(chatId)
    const recheck = due !== null && due <= this.now()
    if (!missing.length || (!message && !recheck)) return

    const local = await this.local(chatId)
    const { id, send } = local.box
    const epoch = latestEpoch(record)
    const secrets = this.identity(chatId).secrets
    const box = boxEntry(chatId, record.selfId, secrets, { id, send }, false, epoch)
    // As many of our latest messages as fit; the rest follow when they join.
    let size = 0
    const own = this.messages(chatId).filter((m) => m.memberId === record.selfId)
    const left = own.filter((m) => !isGone(m.payload))
    // If they've all expired, an empty one still says who this is.
    const messages = (left.length ? left : own.slice(-1).map(erased))
      .map((m) => m.payload)
      .reverse()
      .filter((p) => (size += utf8(JSON.stringify(p)).length) <= MAX_INVITATION_TEXT)
      .reverse()

    // Under our account name, show the verified addresses behind it, so
    // people who allowlisted us needn't accept a request. Never under a
    // chat name: that would say who's behind it.
    const proof = record.name === null && !record.separate ? await this.addressProof() : null

    for (const { memberId, address, card, devices } of missing) {
      const target = card ? { card } : { address }
      let bundles = this.doors.get(memberId)
      if (!bundles || recheck) {
        const found = await this.spend((pass) =>
          this.options.anonymous<{ bundles: DeviceBundle[] }>('door/lookup', { pass, ...target })
        )
        bundles = found.bundles
        this.doors.set(memberId, bundles)
      }
      // Not the account this address or card led to before: hold it until
      // they say these keys are fine (M-A).
      const account = accountOfBundles(bundles)
      const key = pinKeyOf(target)
      const pinned = this.contactsKept().pins[key]
      if ((pinned && pinned !== account) || account === 'mixed') {
        await this.warn(chatId, memberId, { kind: 'changed', pins: [key], account })
        await this.updateRecord(chatId, (current) => ({
          ...current,
          invited: current.invited.map((i) =>
            i.memberId === memberId ? { ...i, held: account } : i
          ),
        }))
        continue
      }
      const fresh = message ? bundles : bundles.filter((b) => !devices.includes(b.deviceId))
      if (!fresh.length) continue
      const { joinKey } = places.find((p) => p.memberId === memberId)!
      const invitation: Invitation = {
        v: 1,
        type: 'invite',
        secret: record.secret,
        charter: record.charter,
        memberId,
        joinKey,
        box,
        ...(record.boards?.length && { boards: record.boards }),
        messages,
        ...(proof && {
          sender: makeClaim(
            this.options.account.identity.secrets,
            proof,
            chatId,
            memberId,
            this.identity(chatId).public
          ),
        }),
        ...(this.vouches(chatId) && { vouch: this.ourVouch(chatId) }),
      }
      const envelopes: { deviceId: string; body: string }[] = []
      for (const bundle of fresh) {
        const { envelope } = await sealFor(
          this.device(chatId, local),
          null,
          bundle,
          utf8(JSON.stringify(invitation))
        )
        envelopes.push({ deviceId: bundle.deviceId, body: JSON.stringify(envelope) })
      }
      const ref = newRef()
      await this.spend((pass) =>
        this.options.anonymous('door/invite', { pass, ...target, ref, envelopes })
      )
      await this.updateRecord(chatId, (current) => ({
        ...current,
        invited: current.invited.map((i) =>
          i.memberId === memberId
            ? {
                ...i,
                account,
                devices: [...new Set([...i.devices, ...fresh.map((b) => b.deviceId)])],
              }
            : i
        ),
      }))
    }
    if (recheck) await this.markRechecked(chatId)
  }

  private now() {
    return this.options.now?.() ?? Date.now()
  }

  /** When we last looked for this chat's people, kept across reloads (and tabs). */
  private async rechecks() {
    return (await this.options.store.get<Record<string, number>>(RECHECKS_KEY)) ?? {}
  }

  private async markRechecked(chatId: string) {
    const rechecks = await this.rechecks()
    await this.options.store.put(RECHECKS_KEY, { ...rechecks, [chatId]: this.now() })
  }

  /**
   * When to look again for people in this chat who haven't joined, or null
   * if nobody's missing or we stopped (30 days after we last wrote).
   */
  /** Invited, not joined yet, and not removed: who still gets invitations. */
  private uninvited(chatId: string) {
    const record = this.record(chatId)
    const { gone } = this.control(chatId)
    return record.invited.filter((i) => !record.pins[i.memberId] && !gone[i.memberId])
  }

  private async recheckDue(chatId: string) {
    if (!this.vault.get(`places/${chatId}`)) return null // someone else's chat
    const record = this.record(chatId)
    if (record.over || !this.uninvited(chatId).length) return null
    const ours = this.messages(chatId).findLast((m) => m.memberId === record.selfId)
    // Started for a video still on its way: nothing to invite anyone to yet.
    if (!ours) return null
    const wrote = Date.parse(ours.payload.sentAt)
    const every = RECHECKS.find(([age]) => this.now() - wrote < age)?.[1]
    if (every === undefined) return null
    const rechecks = await this.rechecks()
    return (rechecks[chatId] ?? 0) + every
  }

  /**
   * Picks up invitations sent to our account. Returns the chats involved.
   * New chats follow our `requests` setting, unless the sender proves an
   * address on our allowlist. Turning one away says nothing to anyone:
   * the sender can't tell it from not having been read yet.
   */
  async receiveInvitations() {
    const { invitations, requests, proofKey, cardVersion } = await this.options.signedIn<{
      invitations: { id: number; body: string }[]
      requests: MessageRequests
      proofKey: PublicKeyB64
      cardVersion?: number
    }>('GET', '/door/invitations')
    if (cardVersion !== undefined) await this.keepCardsFrom(cardVersion)
    const allowed = new Set(this.allowlist().map(addressHash))
    const chatIds: string[] = []
    const seen = new Set(this.vault.get<{ ids: string[] }>(SEEN_INVITATIONS)?.ids ?? [])
    const opening: string[] = []
    for (const { body } of invitations) {
      let opened: ReturnType<typeof checkInvitation>
      try {
        const envelope = JSON.parse(body) as Envelope
        // The server could hand back an old invitation (to a chat since
        // deleted, say): each one is opened once.
        const sid = sessionIdOf(envelope)
        if (seen.has(sid)) continue
        seen.add(sid)
        opening.push(sid)
        const { record, plaintext } = await openFrom(this.options.account, null, envelope)
        opened = checkInvitation(JSON.parse(fromUtf8(plaintext)), record.identity)
        if (opened.invitation.box.box.id !== record.deviceId) throw new Error('Wrong mailbox')
      } catch (error) {
        console.warn('Ignoring a bad invitation', (error as Error).message)
        continue
      }
      const { invitation, keys, messages, members } = opened
      const { charter, memberId, joinKey, secret, boards } = invitation
      const existing = this.vault.get<ChatRecord>(`chat/${keys.chatId}`)
      if (existing?.request === 'declined') continue
      const hashes = claimedHashes(
        proofKey,
        invitation.sender,
        keys.chatId,
        memberId,
        charter.creator.identity
      )
      // Who these addresses belonged to before (M-A).
      const vouched = members[0].account ? fingerprint(members[0].account) : null
      const pinKeys = hashes.map((h) => `a:${h}`)
      const pinned = this.contactsKept().pins
      const warning: KeyWarning | null = !pinKeys.some((k) => pinned[k])
        ? null
        : !vouched
          ? { kind: 'unconfirmed', pins: pinKeys, account: null }
          : pinKeys.some((k) => pinned[k] && pinned[k] !== vouched)
            ? { kind: 'changed', pins: pinKeys, account: vouched }
            : null
      if (!existing && vouched && !warning) await this.pinContacts(pinKeys, vouched)
      let request: ChatRecord['request']
      if (!existing && requests !== 'open') {
        if (!hashes.some((h) => allowed.has(h))) {
          if (requests === 'block') continue
          request = 'pending'
        }
      }
      // Not who these addresses were before: only shown as a request.
      if (!existing && warning) request = 'pending'
      const createdAt = new Date().toISOString()
      const card = existing ? null : await this.takeCard()
      await this.vault.update<ChatRecord>(
        `chat/${keys.chatId}`,
        (current) =>
          (current && extendsBoards(boards, current.boards) ? { ...current, boards } : current) ?? {
            chatId: keys.chatId,
            secret,
            ...(boards?.length && { boards }),
            charter,
            selfId: memberId,
            joinKey,
            createdAt,
            name: null,
            separate: false,
            card,
            readAt: '',
            invited: [],
            pins: { [charter.creator.memberId]: fingerprint(charter.creator.identity) },
            ...(vouched && { accounts: { [charter.creator.memberId]: vouched } }),
            ...(warning && { warnings: { [charter.creator.memberId]: warning } }),
            ...(request && { request }),
          }
      )
      // Another browser may have declined it just now.
      if (this.vault.get<ChatRecord>(`chat/${keys.chatId}`)?.request === 'declined') continue
      for (const payload of messages) {
        await this.keep(keys.chatId, {
          memberId: charter.creator.memberId,
          payload: receivedAt(payload),
        })
      }
      chatIds.push(keys.chatId)
    }
    if (opening.length) {
      await this.vault.update<{ ids: string[] }>(SEEN_INVITATIONS, (current) => ({
        ids: [...opening.reverse(), ...(current?.ids ?? [])].slice(0, MAX_SEEN_INVITATIONS),
      }))
    }
    if (invitations.length) {
      await this.options.signedIn('POST', '/door/invitations/ack', {
        ids: invitations.map((i) => i.id),
      })
    }
    return chatIds
  }

  /**
   * First copy wins: nobody can rewrite a message, or change how long it
   * lasts, by sending it again.
   */
  private async keep(chatId: string, message: ChatMessage) {
    const { memberId, payload } = message
    // Older browsers still announce name changes. Not kept: see `rename`.
    if (payload.type === 'name') return
    // A group's new board: kept with the chat, not shown as a message.
    if (payload.type === 'board') return this.adoptBoard(chatId, memberId, payload)
    const moderated = payload.type === 'delete' && payload.of && payload.of !== memberId
    if (moderated || payload.type === 'group') {
      // Not allowed to: as if it never came.
      if (!(await this.allowed(chatId, memberId, payload))) return
    }
    if (payload.type === 'group') await this.applyGroupChange(chatId, message)
    if (payload.type === 'delete') await this.applyDelete(chatId, message)
    await this.vault.update<ChatMessage>(
      messageName(chatId, memberId, payload.ref),
      (current) => current ?? (isGone(payload) ? erased(message) : message)
    )
  }

  /* -------------------------------- Receiving ------------------------------- */

  /**
   * Adds this browser to the most recent chat it isn't in yet. Returns
   * whether there may be more. One at a time, because a new browser can have
   * hundreds, each with slow key generation.
   */
  async setUpNext() {
    for (const { record, messages } of this.list()) {
      const { chatId, joinKey, selfId } = record
      if (joinKey && !messages.some((m) => m.memberId === selfId)) continue
      const local = await this.existing(chatId)
      if (local?.announced) continue
      await this.announce(chatId)
      return true
    }
    return false
  }

  /** One round of everything: unsent messages, invitations, mailboxes, new members. */
  async catchUp(all = true) {
    await this.eraseExpired()
    await this.flush()
    await this.vault.sync()
    await this.sendPending()
    await this.receiveInvitations()
    let more = await this.setUpNext()
    if (all) while (more) more = await this.setUpNext()
    await this.receive()
    await this.settleImages()
    // Who has joined since: free, unlike looking them up again. In a group,
    // also who runs it, and who left or was removed.
    for (const { record } of this.list()) {
      const group = isGroup(record.charter) && !record.over
      if (group || record.invited.some((i) => !record.pins[i.memberId])) {
        await this.readBoard(record.chatId)
      }
    }
    // Mailboxes listed before previews existed: their peek key goes up once.
    // Not worth failing a catch-up over (offline, or out of passes): next time.
    for (const { chatId } of await this.boxes()) {
      const local = await this.existing(chatId)
      if (local?.peek?.posted) continue
      try {
        await this.postPeek(chatId)
      } catch (error) {
        console.warn('Peek key not listed yet', (error as Error).message)
      }
    }
    await this.stockUp()
    await this.renewAddressProof()
  }

  /**
   * Only what goes out: unsent messages, and people who haven't joined if
   * it's time to look for them again. Quick enough for the moment after
   * someone leaves the app.
   */
  async sendPending() {
    await this.flush()
    for (const { chatId, name } of await this.pending()) await this.finishSending(chatId, name)
    for (const { record } of this.list()) {
      const due = await this.recheckDue(record.chatId)
      if (due === null || due > this.now()) continue
      await this.readBoard(record.chatId)
      try {
        await this.invite(record.chatId, false)
      } catch (error) {
        // Out of passes for today: try again at the next slot, not right away.
        if (statusOf(error) !== 429) throw error
        await this.markRechecked(record.chatId)
      }
    }
  }

  /**
   * When `sendPending` next has something to do (ms): now while anything
   * is unsent, else the next look for someone who hasn't joined. Null if
   * nothing is waiting.
   */
  async nextRetry() {
    const [pending, outbox] = await Promise.all([this.pending(), this.outbox()])
    if (pending.length || outbox.length) return this.now()
    let next: number | null = null
    for (const { record } of this.list()) {
      const due = await this.recheckDue(record.chatId)
      if (due !== null) next = Math.min(next ?? due, due)
    }
    return next
  }

  /** Reads our mailboxes. Returns the chats that got something new. */
  async receive() {
    const changed = new Set<string>()
    const boxes = await this.boxes()
    for (const { chatId } of boxes) await this.saveReceived(chatId)
    if (!boxes.length) return changed
    const request = boxes.map(({ id, read }) => ({ id, read }))

    for (let round = 0; round < 20; round++) {
      const { messages, low } = await this.options.anonymous<{
        messages: Waiting[]
        low: string[]
      }>('mailbox/read', { boxes: request })
      if (round === 0) {
        for (const box of boxes) if (low.includes(box.id)) await this.addKeys(box.chatId)
        for (const box of boxes) await this.rotateKeys(box.chatId)
      }
      const done: number[] = []
      for (const waiting of messages) {
        const chatId = boxes.find((b) => b.id === waiting.box)!.chatId
        const result = await this.open(chatId, waiting)
        if (result !== 'held') done.push(waiting.id)
        if (result === 'new') changed.add(chatId)
      }
      if (!done.length) break
      for (const { chatId } of boxes) await this.saveReceived(chatId)
      await this.options.anonymous('mailbox/ack', { boxes: request, ids: done })
    }
    return changed
  }

  private async addKeys(chatId: string) {
    const local = await this.local(chatId)
    if (Object.keys(local.secrets.opks).length + ONE_TIME_KEYS > MAX_UNUSED_KEYS) return
    const { upload, secrets } = generateOneTimePrekeys(
      this.identity(chatId).secrets,
      local.box.id,
      ONE_TIME_KEYS
    )
    // Private halves first, or a key could be used that we can't open.
    Object.assign(local.secrets.opks, secrets.opks)
    Object.assign(local.secrets.pqOpks, secrets.pqOpks)
    await this.saveLocal(chatId, local)
    const { id, read } = local.box
    await this.options.anonymous('mailbox/keys', { id, read, oneTime: packKeys(upload) })
  }

  /**
   * Replaces this mailbox's signed prekeys once a month (see rotatePrekeys).
   * The new private halves are saved before the server hears of them, and
   * the bundle is sent again until it gets there.
   */
  private async rotateKeys(chatId: string) {
    const local = await this.local(chatId)
    if (!local.unsentBundle) {
      if (!prekeysDue(local.secrets, this.now())) return
      const identity = this.identity(chatId)
      const rotated = rotatePrekeys(identity, local.box.id, local.secrets, this.now())
      const bundle: DeviceBundle = {
        deviceId: local.box.id,
        identity: identity.public,
        cert: rotated.cert,
        spk: rotated.spk,
        pqLastResort: rotated.pqLastResort,
      }
      local.secrets = rotated.secrets
      local.unsentBundle = JSON.stringify(bundle)
      await this.saveLocal(chatId, local)
    }
    const { id, read } = local.box
    try {
      await this.options.anonymous('mailbox/keys', { id, read, bundle: local.unsentBundle })
    } catch (error) {
      // Offline or busy: the old keys still work for a while. Next time.
      console.warn('New keys not sent yet', (error as Error).message)
      return
    }
    const saved = await this.local(chatId)
    delete saved.unsentBundle
    await this.saveLocal(chatId, saved)
  }

  private async saveReceived(chatId: string) {
    const local = await this.local(chatId)
    if (!local.unsaved.length && !local.syncs.length) return
    for (const message of local.unsaved) await this.keep(chatId, message)
    for (const { box, body } of local.syncs) await this.answerSync(chatId, box, body)
    await this.saveLocal(chatId, { ...(await this.local(chatId)), unsaved: [], syncs: [] })
  }

  /** Who a message is from, by the session it belongs to. */
  private senderBox(local: LocalChat, envelope: Envelope) {
    const sid = toB64(decodeHeader(fromB64(envelope.header)).sid)
    const known = Object.values(local.peers).find((peer) =>
      peer.sessions.some((s) => toB64(s.state.sid as Bytes) === sid)
    )
    return known?.deviceId ?? envelope.init?.deviceId ?? null
  }

  /**
   * Only network failures throw (and leave the message for next time).
   * Whatever is wrong with the message itself ends here, so nobody can
   * block a mailbox by putting nonsense in it.
   */
  private async open(chatId: string, waiting: Waiting): Promise<'new' | 'done' | 'held'> {
    let local = await this.local(chatId)
    let envelope: Envelope
    let from: string | null
    try {
      envelope = JSON.parse(waiting.body) as Envelope
      from = this.senderBox(local, envelope)
    } catch {
      return 'done'
    }
    if (!from) return this.hold(waiting)
    const owner = () => local.members.find((m) => m.boxes.some((b) => b.id === from))
    if (!owner()) local = await this.readBoard(chatId)
    const member = owner()
    if (!member?.identity) return this.hold(waiting)
    // Left or removed from the group: nothing of theirs counts any more.
    if (this.control(chatId).gone[member.memberId]) return 'done'

    let opened: Awaited<ReturnType<typeof openFrom>>
    try {
      opened = await openFrom(this.device(chatId, local), local.peers[from] ?? null, envelope, {
        expectedIdentity: member.identity,
      })
      if (!sameIdentity(opened.record.identity, member.identity)) return 'done'
    } catch (error) {
      return error instanceof ChainStartMissingError ? this.hold(waiting) : 'done'
    }

    // Saved together with the new session state: it can't be opened twice.
    const next = { ...local, peers: { ...local.peers, [from]: opened.record } }
    if (opened.consumed) {
      // Used once, then gone: a recording of this message can't be opened again.
      const { opkId, pqOpkId } = opened.consumed
      next.secrets = { ...local.secrets, opks: { ...local.secrets.opks } }
      next.secrets.pqOpks = { ...local.secrets.pqOpks }
      if (opkId !== undefined) delete next.secrets.opks[opkId]
      if (pqOpkId !== undefined) delete next.secrets.pqOpks[pqOpkId]
    }
    try {
      const payload = receivedAt(checkPayload(JSON.parse(fromUtf8(opened.plaintext)), chatId))
      if (payload.type === 'sync') next.syncs = [...local.syncs, { box: from, body: payload.body }]
      else next.unsaved = [...local.unsaved, { memberId: member.memberId, payload }]
    } catch {
      // Opened, but not a message we understand.
    }
    await this.saveLocal(chatId, next)
    return next.unsaved === local.unsaved ? 'done' : 'new'
  }

  /** Not openable yet. Leave it waiting, but not forever. */
  private hold(waiting: Waiting) {
    const tries = (this.held.get(waiting.id) ?? 0) + 1
    this.held.set(waiting.id, tries)
    if (tries < MAX_HELD) return 'held' as const
    this.held.delete(waiting.id)
    return 'done' as const
  }

  /** Sends a new browser in the chat whatever of ours it doesn't have. */
  private async answerSync(chatId: string, box: string, body: string) {
    const { selfId } = this.record(chatId)
    const has = new Set(body.split(' '))
    const missing = this.messages(chatId)
      .filter((m) => m.memberId === selfId && !has.has(m.payload.ref) && !isGone(m.payload))
      .slice(-MAX_SYNC)
    for (const { payload } of missing) await this.deliver(chatId, payload, box)
    for (const payload of [...this.restatements(chatId), ...this.boardsWeMoved(chatId)]) {
      if (!has.has(payload.ref)) await this.deliver(chatId, payload, box)
    }
  }

  /**
   * The secrets of the boards we moved the group to, again, for a browser
   * that may have missed them (a new one, or one that was away): only the
   * member who moved a board can hand out its secret.
   */
  private boardsWeMoved(chatId: string): ChatPayload[] {
    const record = this.record(chatId)
    const moves = this.control(chatId).moves ?? []
    return moves.flatMap((move, i) => {
      const secret = record.boards?.[i]
      if (move.by !== record.selfId || !secret) return []
      return [this.boardPayload(chatId, move.n, secret)]
    })
  }

  /** The same ref however often it's sent, so it's only handed over once per browser. */
  private boardPayload(chatId: string, n: number, secret: string): ChatPayload {
    const ref = toB64(sha256Hash(utf8(`Chatter/board/${chatId}/${n}`))).slice(0, 22)
    return { ...this.payload(chatId, 'board', ''), ref, board: { n, secret } }
  }

  /**
   * The group's name and photo as they stand, from its owner, for a new
   * browser in the chat: whoever set them may have left since, and nobody
   * else would send them. Each keeps the time it was set, so it never
   * overrides a newer change, and the same ref however often it's sent.
   */
  private restatements(chatId: string): ChatPayload[] {
    const record = this.record(chatId)
    const info = record.group
    if (!info || !isGroup(record.charter) || this.control(chatId).owner !== record.selfId) return []
    const restate = (set: 'name' | 'photo', at: string) => ({
      ...this.payload(chatId, 'group', set === 'name' ? (info.name ?? '') : ''),
      ref: restatedRef(chatId, set, at),
      sentAt: at,
      set,
      ...(set === 'photo' && { photo: info.photo }),
    })
    return [
      ...(info.nameAt ? [restate('name', info.nameAt)] : []),
      ...(info.photoAt ? [restate('photo', info.photoAt)] : []),
    ]
  }

  /* -------------------------------- Requests -------------------------------- */

  /** Emails and phone numbers whose chats skip the request step. */
  allowlist(): string[] {
    return this.vault.get<{ addresses: string[] }>(ALLOWLIST)?.addresses ?? []
  }

  /** Throws on an entry that isn't an email or a US/Canadian number. */
  async setAllowlist(entries: string[]) {
    const addresses = entries.map((entry) => {
      const address = normalizeAddress(entry)
      if (!address) throw new Error(`"${entry}" isn't an email address or phone number.`)
      return address
    })
    await this.vault.update(ALLOWLIST, () => ({ addresses: [...new Set(addresses)] }))
  }

  /**
   * Shows the request's messages. The sender learns nothing until we write.
   * Its images follow our image setting from now on.
   */
  async acceptRequest(chatId: string) {
    await this.updateRecord(chatId, ({ request: _, ...record }) => record)
    await this.settleImages()
  }

  /** Erases its messages here and ignores the chat from now on. Tells nobody. */
  async declineRequest(chatId: string) {
    await this.updateRecord(chatId, (record) => ({ ...record, request: 'declined' }))
    await this.erase(this.messages(chatId))
  }

  /* --------------------------------- Images --------------------------------- */

  /** Whether images others send are fetched by themselves, on request, or never. */
  images(): ImageSetting {
    return this.vault.get<{ images: ImageSetting }>(IMAGES)?.images ?? 'auto'
  }

  /** For images we haven't decided about yet, including ones already waiting. */
  async setImages(images: ImageSetting) {
    await this.vault.update(IMAGES, () => ({ images }))
    await this.settleImages()
  }

  /**
   * Decides about new images from others, by our setting. Nothing is fetched
   * from a chat we haven't accepted: that would tell the sender it was read.
   * A failed download is tried again next time.
   */
  async settleImages() {
    const setting = this.images()
    for (const record of this.vault.list<ChatRecord>('chat/')) {
      if (record.request) continue
      for (const message of this.messages(record.chatId)) {
        const { memberId, payload, imageState } = message
        const media = payload.type === 'image' ? payload.image : payload.video
        if (!media || imageState) continue
        if (memberId === record.selfId || isGone(payload)) continue
        if (setting === 'block') await this.erase([message], 'blocked')
        else if (setting === 'ask') await this.setImageState(message, 'ask')
        // Videos are too big to fetch under the lock: see `videosToFetch`.
        else if (payload.type === 'image') {
          try {
            await this.fetchImage(record.chatId, memberId, payload.ref)
          } catch (error) {
            console.warn('Image not fetched yet', (error as Error).message)
          }
        }
      }
    }
  }

  /** Changes what we did with an image, unless another browser decided first. */
  private async setImageState(message: ChatMessage, state: ImageState) {
    const { chatId, ref } = message.payload
    const result = await this.vault.update<ChatMessage>(
      messageName(chatId, message.memberId, ref),
      (current) =>
        !current || (current.imageState && current.imageState !== 'ask')
          ? current!
          : { ...current, imageState: state }
    )
    return result?.imageState
  }

  /**
   * Downloads someone's image, checks it's the one they sent, and keeps it
   * in our vault. For "Show image", or by itself if our setting allows.
   */
  async fetchImage(chatId: string, memberId: string, ref: string) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (!message || message.payload.type !== 'image') throw new Error('Unknown image')
    const { image } = message.payload
    if (message.imageState === 'saved') return
    if (!image || isGone(message.payload)) throw new Error('This image is no longer available.')

    let bytes: Uint8Array
    try {
      const { body } = await this.options.anonymous<{ body: string }>('blob/get', {
        id: image.id,
        token: image.token,
      })
      bytes = await openBytes(image.key, image.hash, fromB64(body))
    } catch (error) {
      const broken = error instanceof ProtocolError || error instanceof DecryptError
      if (statusOf(error) !== 404 && !broken) throw error // offline: try again later
      await this.setImageState(message, 'lost')
      return
    }
    const name = imageName(chatId, memberId, ref)
    await this.vault.putBlob(name, bytes)
    // Declined in another browser meanwhile: theirs stands.
    if ((await this.setImageState(message, 'saved')) !== 'saved') {
      await this.vault.removeBlobs([name])
    }
  }

  /** Erases the image here without fetching it. The sender isn't told. */
  async declineImage(chatId: string, memberId: string, ref: string) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (message?.payload.type === 'image') await this.erase([message], 'declined')
  }

  /**
   * Videos from others our setting says to fetch by themselves, and that
   * nobody has fetched or declined yet. Not from chats we haven't accepted.
   */
  videosToFetch() {
    if (this.images() !== 'auto') return []
    return this.vault
      .list<ChatRecord>('chat/')
      .filter((record) => !record.request)
      .flatMap((record) =>
        this.messages(record.chatId).filter(
          ({ memberId, payload, imageState }) =>
            payload.type === 'video' &&
            payload.video &&
            !imageState &&
            memberId !== record.selfId &&
            !isGone(payload)
        )
      )
  }

  /**
   * Downloads someone's video part by part, checks each is what they sent,
   * and keeps it in our vault. It touches no sessions or passes, so it runs
   * outside the chat lock; `finishVideo` (under the lock) then records it.
   * 'lost' if it's expired or was tampered with.
   */
  async downloadVideo(
    chatId: string,
    memberId: string,
    ref: string,
    onProgress?: PartProgress,
    signal?: AbortSignal
  ): Promise<'saved' | 'lost'> {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (!message || message.payload.type !== 'video') throw new Error('Unknown video')
    if (message.imageState === 'saved') return 'saved'
    const { video } = message.payload
    if (!video || isGone(message.payload)) throw new Error('This video is no longer available.')
    const total = video.parts.length
    onProgress?.(0, total)
    for (let part = 0; part < total; part++) {
      let bytes: Uint8Array
      for (let attempt = 1; ; attempt++) {
        signal?.throwIfAborted()
        try {
          const { body } = await this.options.anonymous<{ body: string }>('blob/get', {
            id: video.id,
            token: video.token,
            idx: part,
          })
          bytes = await openPart(video.key, video.parts[part], part, total, fromB64(body))
          break
        } catch (error) {
          const broken = error instanceof ProtocolError || error instanceof DecryptError
          if (statusOf(error) === 404 || broken) return 'lost'
          if (attempt >= PART_TRIES || !retryable(error) || signal?.aborted) throw error
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt))
        }
      }
      const name = videoName(chatId, memberId, ref, part)
      await this.vault.putBlob(name, bytes, { cache: part === 0 })
      onProgress?.(part + 1, total)
    }
    return 'saved'
  }

  /** Records a download's outcome, unless another browser decided first. */
  async finishVideo(chatId: string, memberId: string, ref: string, outcome: 'saved' | 'lost') {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (!message || message.payload.type !== 'video') return
    if ((await this.setImageState(message, outcome)) !== 'saved') {
      await this.vault.removeBlobs(blobNames(message))
    }
  }

  /** Erases the video here without fetching it. The sender isn't told. */
  async declineVideo(chatId: string, memberId: string, ref: string) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (message?.payload.type === 'video') await this.erase([message], 'declined')
  }

  /** A video's still, from our vault, or null if we don't have it. */
  async loadPoster(chatId: string, memberId: string, ref: string) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    if (!message?.payload.video || message.imageState !== 'saved') return null
    return this.vault.getBlob(videoName(chatId, memberId, ref, 0))
  }

  /**
   * A video's bytes from our vault, as its parts in order, or null if we
   * don't have it (or a part is missing). Outside the lock.
   */
  async loadVideo(
    chatId: string,
    memberId: string,
    ref: string,
    onProgress?: PartProgress,
    signal?: AbortSignal
  ) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    const video = message?.payload.video
    if (!video || message.imageState !== 'saved') return null
    const total = video.parts.length
    const chunks: Uint8Array[] = []
    onProgress?.(1, total)
    for (let part = 1; part < total; part++) {
      signal?.throwIfAborted()
      const name = videoName(chatId, memberId, ref, part)
      const bytes = await this.vault.getBlob(name, { cache: false })
      if (!bytes) return null
      chunks.push(bytes)
      onProgress?.(part + 1, total)
    }
    return { chunks, mime: video.mime }
  }

  /** The image's bytes from our vault, or null if we don't have it. */
  async loadImage(chatId: string, memberId: string, ref: string) {
    const message = this.vault.get<ChatMessage>(messageName(chatId, memberId, ref))
    const image = message?.payload.image
    if (!image || message.imageState !== 'saved') return null
    const bytes = await this.vault.getBlob(imageName(chatId, memberId, ref))
    return bytes && { bytes, mime: image.mime }
  }

  /**
   * Our verified addresses, signed by the server, if we have any. Fetched
   * ahead of time (and kept for days), so asking for one can't be timed
   * back to an invitation.
   */
  private async addressProof() {
    const proof = await this.options.store.get<AddressProof>(PROOF)
    return proofUsable(proof) ? proof : null
  }

  private async renewAddressProof() {
    const current = await this.options.store.get<AddressProof>(PROOF)
    if (current && Date.parse(current.expires) - Date.now() > PROOF_RENEW_MS) return
    const { key } = proofKeyOf(this.options.account.identity.secrets)
    try {
      const { proof } = await this.options.signedIn<{ proof: AddressProof }>(
        'POST',
        '/door/proof',
        { key }
      )
      await this.options.store.put(PROOF, proof)
    } catch (error) {
      // Optional: without one, people's request settings apply to us as usual.
      console.warn('Address proof not renewed', (error as Error).message)
    }
  }

  /* ------------------------------ Notifications ----------------------------- */

  /** What this phone's notifications show, unless a chat says otherwise. */
  async previewSettings(): Promise<Preview> {
    return { ...DEFAULT_PREVIEW, ...(await this.options.store.get<Preview>(PREVIEW)) }
  }

  async setPreviewSettings(preview: Preview) {
    await this.options.store.put(PREVIEW, { name: preview.name, text: preview.text })
  }

  /** This chat's own choice; missing parts follow `previewSettings`. */
  async chatPreview(chatId: string): Promise<PreviewChoice> {
    const local = await this.existing(chatId)
    return local?.preview ?? {}
  }

  async setChatPreview(chatId: string, choice: PreviewChoice) {
    const preview: PreviewChoice = {}
    if (choice.name !== undefined) preview.name = choice.name
    if (choice.text !== undefined) preview.text = choice.text
    await this.saveLocal(chatId, { ...(await this.local(chatId)), preview })
  }

  /**
   * What the notification extension needs to show previews: for each chat
   * that notifies this phone and shows something, its peek key, what to
   * show, and a tag that groups its notifications. Chats showing neither
   * name nor message leave their key out, so it isn't on the phone at all.
   */
  async previewKeys(): Promise<PreviewKeys[]> {
    const settings = await this.previewSettings()
    const chats: PreviewKeys[] = []
    for (const { id, chatId } of await this.boxes()) {
      const local = await this.existing(chatId)
      if (!local?.peek || (local.notify ?? 'on') !== 'on') continue
      const name = local.preview?.name ?? settings.name
      const text = local.preview?.text ?? settings.text
      if (!name && !text) continue
      const names = new Map(this.people(chatId).map((p) => [p.memberId, p.name]))
      // Who can sign a preview here: everyone else who has joined and is still in.
      const { gone } = this.control(chatId)
      const members = local.members
        .filter((m) => m.identity && m.memberId !== this.record(chatId).selfId && !gone[m.memberId])
        .map((m) => ({
          id: m.memberId,
          key: m.identity!.sig,
          ...(name && { name: names.get(m.memberId) ?? 'Someone' }),
        }))
      chats.push({
        thread: threadOf(chatId),
        box: id,
        secret: local.peek.secret,
        name,
        text,
        members,
      })
    }
    return chats
  }

  /**
   * Shown notifications that should go: read, deleted, expired, or in a chat
   * that's gone. Ones about messages this browser hasn't fetched yet stay.
   */
  staleNotifications(shown: { id: string; thread?: string; message?: string }[]) {
    const chats = new Map<string, string>()
    for (const { chatId } of this.vault.list<ChatRecord>('chat/')) {
      chats.set(threadOf(chatId), chatId)
    }
    return shown
      .filter(({ thread, message }) => {
        if (!thread || !message) return false
        const chatId = chats.get(thread)
        if (!chatId) return true
        const found = this.messages(chatId).find((m) => m.payload.ref === message)
        if (!found) return false
        return isGone(found.payload) || found.payload.sentAt <= this.record(chatId).readAt
      })
      .map(({ id }) => id)
  }

  /** Null while this browser has no mailbox here (nothing to notify about). */
  async notifications(chatId: string): Promise<'on' | 'off' | null> {
    const local = await this.existing(chatId)
    return local?.announced && !local.retired ? (local.notify ?? 'on') : null
  }

  /**
   * Whether to ask, on opening this group, if this phone should be notified
   * about it. Groups start with notifications off, and each phone asks once,
   * as soon as it has a mailbox there to be notified about.
   */
  async asksAboutNotifications(chatId: string) {
    const record = this.record(chatId)
    if (!isGroup(record.charter) || record.over || record.request) return false
    const local = await this.existing(chatId)
    return Boolean(local?.announced && !local.retired && !local.asked && local.notify === 'off')
  }

  /** The question was answered (or put aside): it isn't asked again on this phone. */
  async askedAboutNotifications(chatId: string) {
    const local = await this.existing(chatId)
    if (local && !local.asked) await this.saveLocal(chatId, { ...local, asked: true })
  }

  /**
   * Turns notifications for this chat on (with this phone's APNs token) or
   * off. On tells the server whose phone this mailbox is on.
   */
  async setNotifications(chatId: string, token: string | null) {
    const local = await this.existing(chatId)
    if (!local?.announced) throw new Error('This chat is still being set up.')
    // Off says nothing to a server that was never told.
    // (Chats turned on before `pushed` existed have only `notify`.)
    if (token || local.pushed || local.notify === 'on')
      await this.sendNotifications([chatId], token)
    await this.saveLocal(chatId, {
      ...(await this.local(chatId)),
      notify: token ? 'on' : 'off',
      pushed: Boolean(token),
    })
  }

  /**
   * Chats that are on but haven't been sent with `token` since this client
   * opened: all of them at first (the phone's token can change), then each
   * new one. Only reads, so it's cheap to ask often.
   */
  async unnotified(token: string) {
    const chatIds: string[] = []
    for (const { chatId } of await this.boxes()) {
      if (this.notified.get(chatId) === token) continue
      if ((await this.notifications(chatId)) === 'on') chatIds.push(chatId)
    }
    return chatIds
  }

  /** Repeats the choices made here, for the chats `unnotified` lists. */
  async refreshNotifications(token: string) {
    const chatIds = await this.unnotified(token)
    if (!chatIds.length) return
    await this.sendNotifications(chatIds, token)
    for (const chatId of chatIds) {
      await this.saveLocal(chatId, { ...(await this.local(chatId)), pushed: true })
    }
  }

  /**
   * The chat a tapped notification was about: the one whose ring key turns
   * `ref` into `ring`. Null if it isn't one of this browser's chats.
   */
  async chatForRing(ref: string, ring: string) {
    for (const { id, chatId } of await this.boxes()) {
      // Any of its boards: someone may not have moved to the newest yet.
      const secrets = boardSecrets(this.record(chatId))
      if (secrets.some((secret) => ringFor(ringKey(secret, id), ref) === ring)) return chatId
    }
    return null
  }

  /** Our mailbox's ring key here: from the board it was last listed on. */
  private async ringKeyOf(chatId: string) {
    const { box, boxEpoch } = await this.local(chatId)
    const secrets = boardSecrets(this.record(chatId))
    return ringKey(secrets[boxEpoch ?? 0] ?? secrets[0], box.id)
  }

  private async sendNotifications(chatIds: string[], token: string | null) {
    const boxes: { id: string; read: string; ringKey: string }[] = []
    for (const chatId of chatIds) {
      const { box } = await this.local(chatId)
      const { id, read } = box
      boxes.push({ id, read, ringKey: await this.ringKeyOf(chatId) })
    }
    await this.options.anonymous('mailbox/notify', { boxes, token })
    for (const chatId of chatIds) {
      if (token) this.notified.set(chatId, token)
      else this.notified.delete(chatId)
    }
  }

  /* ------------------------------- Signing out ------------------------------ */

  /**
   * Takes this browser out of every chat: first its mailboxes, at once, then
   * their listings, which take a signature each.
   */
  async leaveBrowser() {
    const boxes = await this.boxes()
    if (!boxes.length) return
    await this.options.anonymous('mailbox/remove', {
      boxes: boxes.map(({ id, read }) => ({ id, read })),
    })
    for (const { chatId } of boxes) {
      const { box } = await this.local(chatId)
      const { selfId } = this.record(chatId)
      const { secrets } = this.identity(chatId)
      const listed = { id: box.id, send: box.send }
      const epoch = latestEpoch(this.record(chatId))
      await this.postToBoard(chatId, boxEntry(chatId, selfId, secrets, listed, true, epoch), epoch)
    }
  }

  /* ---------------------------- Deleting the account ------------------------- */

  /**
   * Everything the account's chats need before it's deleted. Each group we
   * own goes to whoever was added to it first and is still in (see
   * successorOf), or is deleted if there's nobody; then we leave every
   * group. In chats of two, all our browsers' mailboxes come off the board,
   * so nobody keeps writing to them. Last, the vault goes.
   *
   * Safe to run again after a failure: what's done stays done. Chats we
   * were invited to but never wrote in are left alone, since nobody there
   * knows we have an account.
   */
  async leaveEverything(onProgress?: (progress: { done: number; total: number }) => void) {
    await this.vault.sync()
    const chatIds = this.vault.list<ChatRecord>('chat/').map((r) => r.chatId)
    const total = chatIds.length + 1
    onProgress?.({ done: 0, total })
    for (const [index, chatId] of chatIds.entries()) {
      await this.leaveChat(chatId)
      onProgress?.({ done: index + 1, total })
    }
    await this.options.anonymous('vault/remove', this.vault.id)
    onProgress?.({ done: total, total })
  }

  private async leaveChat(chatId: string) {
    const record = this.record(chatId)
    const { selfId } = record
    // Never answered, or never written in: nobody knows we're here.
    if (record.request || (record.joinKey && !record.pins[selfId])) return
    if (isGroup(record.charter)) {
      if (record.over) return
      const local = await this.readBoard(chatId)
      const group = local.group ?? initialGroup(record.charter)
      if (group.owner === selfId) {
        const joined = (id: string) => Boolean(this.record(chatId).pins[id])
        const successor = successorOf(record.charter, group, joined)
        if (!successor) return this.deleteGroup(chatId)
        await this.makeOwner(chatId, successor)
      }
      if (!this.record(chatId).over) await this.leaveGroup(chatId)
      return
    }
    // A chat of two: only browsers that have a mailbox here can list ours.
    const local = await this.existing(chatId)
    if (!local?.announced || local.retired) return
    const { members } = await this.readBoard(chatId)
    const { secrets } = this.identity(chatId)
    for (const box of members.find((m) => m.memberId === selfId)?.boxes ?? []) {
      const listed = { id: box.id, send: box.send }
      await this.postToBoard(chatId, boxEntry(chatId, selfId, secrets, listed, true))
    }
    await this.retire(chatId)
  }
}
