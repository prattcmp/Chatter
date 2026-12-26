/**
 * Mailboxes that people's own devices fetch, and the server doesn't: what a
 * device and the server say to each other about one (/api/mail/courier).
 *
 * The device talks to the mail server. It hands Chatter each message sealed
 * (shared/e2ee/mail.ts), so all the server learns is where the message is, when
 * it came, how big it is and how it's marked. Its folders keep the place each
 * sync got to, so any of the person's devices can carry on from there, and it
 * lets one at a time do that.
 */
import type { Seal } from '../e2ee/mail.js'
import type { FlagColor } from './flags.js'
import type { Folder } from './folders.js'
import type { RuleCondition } from './rules.js'

/** How long a device has a mailbox to itself after it was last heard from. */
export const LEASE_SECONDS = 120

/** Largest parts of a message a device sends; what's over is left on the mail server. */
export const MAX_TEXT = 512 * 1024
export const MAX_HTML = 2 * 1024 * 1024
export const MAX_FILE = 25 * 1024 * 1024
/** A message larger than this is brought in without its files. */
export const MAX_SOURCE = 40 * 1024 * 1024

export type CourierFolder = {
  id: number
  path: string
  folder: Folder
  uidValidity: number | null
  lastUid: number | null
  oldestUid: number | null
  backfilled: boolean
  /** Messages kept from it. */
  held: number
}

export type Cursor = Pick<CourierFolder, 'uidValidity' | 'lastUid' | 'oldestUid' | 'backfilled'>

/**
 * A change made in Chatter, to make on the mail server too. The version goes
 * back with the answer: changed again meanwhile, it comes up again.
 */
export type CourierChange =
  | {
      id: number
      version: number
      kind: 'update'
      path: string
      uid: number
      isRead: boolean
      isStarred: boolean
      flagColor: FlagColor | null
      /** Where it was moved to. `create`: that folder isn't on the server yet. */
      moveTo: { path: string; create: boolean } | null
    }
  | { id: number; version: number; kind: 'delete'; path: string; uid: number }

/**
 * The same change, for the website: Gmail's and Microsoft's own services know
 * no paths and UIDs. The page finds the message by its Message-ID, which only
 * it can read (`message` is its id here).
 */
export type WebsiteChange = Pick<
  Extract<CourierChange, { kind: 'update' }>,
  'id' | 'version' | 'isRead' | 'isStarred'
> & {
  message: number
  /** Where it is in Chatter, if it was moved. `path`: that folder's, if a device has listed it. */
  movedTo: { folder: Folder; name: string | null; path: string | null } | null
}

/** What the website gets when it takes a mailbox on. */
export type WebsiteStart = Omit<CourierStart, 'changes'> & {
  changes: WebsiteChange[]
  /** When the mailbox was added (ISO 8601): mail from before it isn't new. */
  since: string
}

/** A message of the provider's Inbox that's here, found by its Message-ID's hash. */
export type InboxMessage = Marks & {
  id: number
  messageId: string
  /** Its marks here still have to get to the provider, or it isn't in the Inbox here. */
  settled: boolean
}

/** What the website found in the provider's Inbox. It has no UID until another device sees it. */
export type InboxUpload = Omit<SealedUpload, 'uid'>

export type CourierRule = {
  id: number
  match: 'all' | 'any'
  conditions: RuleCondition[]
  stopProcessing: boolean
}

/** What a device gets when it takes a mailbox on. */
export type CourierStart = {
  changes: CourierChange[]
  rules: CourierRule[]
  /** How many more messages, and bytes, may be kept. Null: no limit. */
  room: { messages: number | null; bytes: number | null }
}

/** Marks on a message here. */
export type Marks = { isRead: boolean; isStarred: boolean; flagColor: FlagColor | null }
export type KnownMessage = Marks & { id: number; uid: number }

export type SealedUpload = {
  seal: Seal
  head: string
  text: string
  body: string
  /** Hashes only the person's devices can make (deviceHash). */
  messageId: string | null
  threadKey: string | null
  /** ISO 8601. */
  date: string | null
  /** Its size on the mail server. */
  size: number
  uid: number
  marks: Marks
  /** From the mailbox's past, not new: no rules. */
  history: boolean
  /** The person's rules that it matches, in order. */
  rules: number[]
  /**
   * Those it may match: they ask the local AI, which only the desktop app
   * runs. That one says later (RulesService.settle).
   */
  waiting: number[]
  files: { seal: Seal; meta: string; size: number }[]
}

/** `files`: which of its files the server still needs, by place in the list. */
export type Stored = { id: number | null; files: { index: number; id: number }[] }

/** How long a device has for one attempt at sending, from when it claimed the message (SealedOutbox). */
export const SEND_WITHIN_MS = 8 * 60_000
