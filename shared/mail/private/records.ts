/**
 * What a person's vault holds for their Private mailboxes, and how changes by
 * two devices are put together. The server sees none of these names or fields
 * (shared/mail/vault/seal.ts).
 */
import type { Address } from '../addresses.js'
import type { MailboxAccess } from '../device/jobs.js'
import type { Filed } from '../filing.js'
import type { FlagColor } from '../flags.js'
import type { Folder } from '../folders.js'
import type { OAuthProvider } from '../oauth_providers.js'
import type { RuleAction, RuleCondition } from '../rules.js'
import { type Merge, kindOf } from '../vault/vault.js'

/* -------------------------------- Mailboxes -------------------------------- */

/** "mailbox/<random>". How to sign in to it isn't here: each device keeps its own. */
export type MailboxRecord = {
  provider: 'imap' | OAuthProvider
  emailAddress: string
  displayName: string | null
  signature: string | null
  isDefault: boolean
  inUnifiedInbox: boolean
  notify: boolean
  /** Null: all. */
  keepCount: number | null
  /** ISO 8601. Mail from before then isn't new. */
  createdAt: string
  /** Its servers, so the person types only the password on another device. */
  servers: (Pick<MailboxAccess, 'incoming' | 'outgoing'> & { user: string }) | null
  /** Its owner is just making it Always on. */
  leaving?: boolean
}

/**
 * "folder/<mailbox>/<path>": one of the mailbox's folders at the provider, and
 * how far it was brought in, by whichever device.
 */
export type FolderRecord = {
  mailbox: string
  path: string
  folder: Folder
  customFolderId: number | null
  /** The person deleted its folder in Chatter: it's left alone. */
  ignored: boolean
  uidValidity: number | null
  lastUid: number | null
  oldestUid: number | null
  backfilled: boolean
}

/* -------------------------------- Messages -------------------------------- */

export type Marks = { isRead: boolean; isStarred: boolean; flagColor: FlagColor | null }

export type FileRecord = {
  /** Its blobs are "<blob>/0" and on. */
  blob: string
  parts: number
  filename: string
  contentType: string
  contentId: string | null
  size: number
}

/** The rest of a message, in a blob (`body`). */
export type BodyRecord = {
  text: string
  html: string | null
  replyTo: Address[]
  inReplyTo: string | null
  references: string | null
  listUnsubscribe: string | null
  listUnsubscribePost: boolean
}

/** A message waits to go out. */
export type Sending = {
  /** When (ISO 8601). */
  at: string
  /** The one attempt that may send it. Never handed to another by itself. */
  claim: string | null
  /** Nobody can tell whether it went: its owner is asked. */
  unsure: boolean
  /** What the Chatter server knows it by, to wake the person's phones in time. All it knows. */
  wake?: string
}

/** "message/<mailbox>/…", or "message/new/<random>" for one written in Chatter. */
export type MessageRecord = Filed<string> & {
  /** Null: that mailbox was removed. */
  mailbox: string | null
  source: 'imap' | 'composed'
  messageId: string | null
  /** The conversation it's in (threads.ts). */
  thread: string | null
  from: Address | null
  to: Address[]
  cc: Address[]
  bcc: Address[]
  subject: string
  snippet: string
  /** ISO 8601. */
  date: string
  /** When a device brought it in, or it was begun. */
  addedAt: string
  /** The rest of it: a blob's name, or in here while it's short and still being written. */
  body: string | BodyRecord
  files: FileRecord[]
  size: number
  labelIds: number[]
  filteredBy: number | null
  /** Rules that ask the local AI: the desktop app has yet to. */
  rulesWaiting: number[] | null
  inviteResponse: 'accepted' | 'tentative' | 'declined' | null
  sending: Sending | null
  sendError: string | null
  /** Written by Chatter (an answer to an invite): once it went, nothing of it stays. */
  quiet?: boolean
  /** Where it is at the provider. `uid` null: it's there, but nobody has seen where. */
  at: { path: string; uid: number | null } | null
  /**
   * As the provider last had it. Where that differs from what's here, a device
   * has yet to change it there. Null: the provider doesn't have it.
   */
  there: (Marks & { folder: Folder; customFolderId: number | null }) | null
}

/**
 * "removal/<random>": a message deleted for good here, that a device has still
 * to delete at the provider. `uid` null: once one has seen where it is.
 */
export type RemovalRecord = {
  mailbox: string
  messageId: string | null
  path: string
  uid: number | null
  /** ISO 8601. */
  at: string
}

/* -------------------------------- Settings -------------------------------- */

/** "label/<random>", "own-folder/<random>", and so on. Their `id` is what messages and rules go by. */
export type LabelRecord = { id: number; name: string; color: FlagColor }
export type OwnFolderRecord = { id: number; name: string }
export type TemplateRecord = { id: number; name: string; subject: string; body: string }
export type TrustedRecord = { address: string }
export type RuleRecord = {
  id: number
  name: string
  enabled: boolean
  position: number
  match: 'all' | 'any'
  conditions: RuleCondition[]
  actions: RuleAction[]
  stopProcessing: boolean
}
/** "settings/home": where labels, rules and the rest are kept (settings.ts). */
export type SettingsHome = { at: 'vault' | 'server' }

/* ------------------------------ Two devices ------------------------------- */

/** Fields that only mean something together: the last device to change any of them decides on all. */
const TOGETHER: Record<string, string[][]> = {
  message: [
    ['folder', 'previousFolder', 'customFolderId', 'snoozedUntil', 'sending', 'sendError'],
    ['isStarred', 'flagColor'],
    ['at', 'there'],
    ['body', 'files', 'snippet', 'subject', 'to', 'cc', 'bcc'],
  ],
}

/** Items that any device names the same way. */
const MADE_BY_ANY = /^(folder|own-folder|trusted|message\/(?!new\/))/

type Fields = Record<string, unknown>
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const further = (pick: (...values: number[]) => number, a: unknown, b: unknown) =>
  a === null ? b : b === null ? a : pick(a as number, b as number)

/** Field by field: what this device changed, on top of what the other one did. */
export const mergeRecords: Merge = (name, before, mine, theirs) => {
  const kind = kindOf(name)
  if (theirs === null && mine && before && kind === 'message') {
    // The other missed it at the provider because this one was just moving it.
    if (!same((mine as MessageRecord).at, (before as MessageRecord).at)) return mine
  }
  // Deleted by either: gone.
  if (mine === null || theirs === null) return null
  const [was, here, there] = [before as Fields | null, mine as Fields, theirs as Fields]
  // New, and there already. Where both would give it the same name, the other
  // device made it too: theirs, to start with. Otherwise it's this one's own.
  if (!was) return MADE_BY_ANY.test(name) ? theirs : mine
  const out: Fields = { ...there }
  const groups = TOGETHER[kind] ?? []
  const grouped = new Set(groups.flat())
  for (const group of groups) {
    if (group.every((field) => same(here[field], was[field]))) continue
    for (const field of group) out[field] = here[field]
  }
  for (const field of Object.keys(here)) {
    if (!grouped.has(field) && !same(here[field], was[field])) out[field] = here[field]
  }
  if (kind === 'folder' && here.uidValidity === there.uidValidity) {
    // Two devices brought in the same mail: as far as either got.
    out.lastUid = further(Math.max, here.lastUid, there.lastUid)
    out.oldestUid = further(Math.min, here.oldestUid, there.oldestUid)
    out.backfilled = Boolean(here.backfilled || there.backfilled)
  }
  if (kind === 'message') {
    // Moved by one, and found in its new place by the other.
    const [a, b] = [out.at, there.at] as MessageRecord['at'][]
    if (a && b && a.uid === null && b.uid !== null && a.path === b.path) out.at = b
  }
  return same(out, there) ? theirs : out
}
