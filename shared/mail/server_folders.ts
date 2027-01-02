/**
 * How a mail server's folders and older mail are taken in. Shared by the
 * server (MailSyncService) and people's own devices (shared/mail/device).
 */
import type { Folder } from './folders.js'

/**
 * Older mail comes in batches per folder, newest first: the first 10, the
 * next 25, then 50 at a time (by how many the folder has here already).
 */
export function backfillBatch(held: number) {
  if (held < 10) return 10
  if (held < 35) return 25
  return 50
}

/** Which folders go first each back-fill round: what people look at most, Junk and Trash last. */
export const BACKFILL_ORDER: Folder[] = ['inbox', 'sent', 'archive', 'custom', 'junk', 'trash']

/** Read and starred are brought up to date for this many of a folder's newest messages. */
export const FLAG_WINDOW = 500

/** IMAP's special-use marks (RFC 6154), and the names servers commonly use without them. */
const SPECIAL_USE: Record<string, Folder> = {
  '\\Sent': 'sent',
  '\\Archive': 'archive',
  '\\Junk': 'junk',
  '\\Trash': 'trash',
}
const COMMON_NAMES: Record<Folder, string[]> = {
  inbox: ['inbox'],
  snoozed: [],
  drafts: [],
  scheduled: [],
  custom: [],
  sent: ['sent', 'sent items', 'sent messages', 'sent mail'],
  archive: ['archive', 'archives'],
  junk: ['junk', 'spam', 'junk e-mail', 'junk email', 'bulk mail'],
  trash: ['trash', 'deleted items', 'deleted messages', 'bin'],
}

/** The list a folder's mail shows in ("sent", "folder-3"), as `listOf` names it. */
export const listFor = ({
  folder,
  customFolderId,
}: {
  folder: Folder
  customFolderId: number | null
}) => (folder === 'custom' ? `folder-${customFolderId}` : folder)

/** A folder as a server lists it. */
export type Listed = { path: string; name: string; specialUse?: string; flags?: Set<string> }

/** Which IMAP folder is which Chatter folder. Drafts stay in Chatter (they're edited here). */
export function mapFolders(list: Listed[]) {
  const map = new Map<Folder, string>()
  const selectable = list.filter((entry) => !entry.flags?.has('\\Noselect'))
  for (const entry of selectable) {
    if (entry.path.toUpperCase() === 'INBOX') map.set('inbox', entry.path)
    const special = entry.specialUse ? SPECIAL_USE[entry.specialUse] : undefined
    if (special && !map.has(special)) map.set(special, entry.path)
  }
  for (const [folder, names] of Object.entries(COMMON_NAMES) as [Folder, string[]][]) {
    if (map.has(folder)) continue
    const match = selectable.find(
      (entry) =>
        names.includes(entry.name.toLowerCase()) || names.includes(entry.path.toLowerCase())
    )
    if (match) map.set(folder, match.path)
  }
  return map
}

/** Folders on a server that aren't Chatter's usual ones, or Gmail's or Proton's own views, or drafts. */
const NOT_CUSTOM_USE = new Set(['\\All', '\\Drafts', '\\Flagged', '\\Important'])
const NOT_CUSTOM_NAMES = new Set(['drafts', 'draft', 'outbox', 'notes', 'templates'])

export function customFolders(list: Listed[], mapped: Set<string>) {
  return list.filter(
    (entry) =>
      !entry.flags?.has('\\Noselect') &&
      !entry.flags?.has('\\NonExistent') &&
      !mapped.has(entry.path) &&
      !(entry.specialUse && NOT_CUSTOM_USE.has(entry.specialUse)) &&
      // Only among its flags, for some (Proton's All Mail and Starred, by way of ImapFlow).
      ![...NOT_CUSTOM_USE].some((use) => entry.flags?.has(use)) &&
      !(entry.specialUse && SPECIAL_USE[entry.specialUse]) &&
      !/^\[(Gmail|Google Mail)\](\/|$)/i.test(entry.path) &&
      !NOT_CUSTOM_NAMES.has(entry.name.toLowerCase()) &&
      entry.path.toUpperCase() !== 'INBOX'
  )
}
