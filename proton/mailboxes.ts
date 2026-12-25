/**
 * How Proton's labels look over IMAP. System labels are top-level
 * mailboxes, folders live under "Folders/", labels under "Labels/" (as
 * Proton's own Bridge shows them). A message is in every mailbox whose label
 * it has: folders are exclusive at Proton, labels aren't.
 */

export const LABEL = {
  inbox: '0',
  allDrafts: '1',
  allSent: '2',
  trash: '3',
  spam: '4',
  allMail: '5',
  archive: '6',
  sent: '7',
  drafts: '8',
  outbox: '9',
  starred: '10',
  allScheduled: '12',
} as const

export const LABEL_TYPE = { label: 1, contactGroup: 2, folder: 3, system: 4 } as const

export const FOLDERS_ROOT = 'Folders'
export const LABELS_ROOT = 'Labels'

export type SystemMailbox = { id: string; name: string; specialUse?: string }

export const SYSTEM_MAILBOXES: SystemMailbox[] = [
  { id: LABEL.inbox, name: 'INBOX' },
  { id: LABEL.drafts, name: 'Drafts', specialUse: '\\Drafts' },
  { id: LABEL.sent, name: 'Sent', specialUse: '\\Sent' },
  { id: LABEL.starred, name: 'Starred', specialUse: '\\Flagged' },
  { id: LABEL.archive, name: 'Archive', specialUse: '\\Archive' },
  { id: LABEL.spam, name: 'Spam', specialUse: '\\Junk' },
  { id: LABEL.trash, name: 'Trash', specialUse: '\\Trash' },
  { id: LABEL.allMail, name: 'All Mail', specialUse: '\\All' },
]

export const SYSTEM_IDS = new Set(SYSTEM_MAILBOXES.map((m) => m.id))

/** A user label or folder as kept in the account's state. */
export type StoredLabel = {
  id: string
  name: string
  path: string
  type: number
  parentId?: string
}

/** What deleting a message (\Deleted + EXPUNGE) means in each kind of mailbox. */
export function expungeAction(labelId: string, labels: Record<string, StoredLabel>) {
  if (labelId === LABEL.trash || labelId === LABEL.spam || labelId === LABEL.drafts) {
    return 'delete' as const
  }
  if (labelId === LABEL.starred || labels[labelId]?.type === LABEL_TYPE.label) {
    return 'unlabel' as const
  }
  return 'trash' as const
}

/** Labels that only ever add to where a message is (the rest are exclusive folders). */
export function isAdditive(labelId: string, labels: Record<string, StoredLabel>) {
  return labelId === LABEL.starred || labels[labelId]?.type === LABEL_TYPE.label
}

/** Every IMAP mailbox name for the account's labels, with its label. */
export function mailboxNames(labels: Record<string, StoredLabel>) {
  const out: { name: string; id: string | null; specialUse?: string }[] = SYSTEM_MAILBOXES.map(
    (m) => ({ name: m.name, id: m.id, specialUse: m.specialUse })
  )
  out.push({ name: FOLDERS_ROOT, id: null }, { name: LABELS_ROOT, id: null })
  for (const label of Object.values(labels)) {
    const root = label.type === LABEL_TYPE.folder ? FOLDERS_ROOT : LABELS_ROOT
    out.push({ name: `${root}/${label.path || label.name}`, id: label.id })
  }
  return out
}

/** The label behind a mailbox name (INBOX in any case), or null. */
export function labelForMailbox(name: string, labels: Record<string, StoredLabel>) {
  const wanted = name.toUpperCase() === 'INBOX' ? 'INBOX' : name
  return mailboxNames(labels).find((m) => m.name === wanted)?.id ?? null
}

/** Splits "Folders/Work/2026" into the kind of label and its path. */
export function parseUserMailbox(name: string) {
  const [root, ...rest] = name.split('/')
  const path = rest.join('/')
  if (!path) return null
  if (root === FOLDERS_ROOT) return { type: LABEL_TYPE.folder, path }
  if (root === LABELS_ROOT) return { type: LABEL_TYPE.label, path }
  return null
}
