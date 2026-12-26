/**
 * The folders every mailbox has, in the order the sidebar lists them.
 * Shared by the server (which files messages) and the app (which lists them).
 */
export const FOLDERS = [
  'inbox',
  'snoozed',
  'drafts',
  'scheduled',
  'sent',
  'archive',
  'junk',
  'trash',
] as const

/** The folders every mailbox has (FOLDERS), or "custom": one of your own (custom_folder_id says which). */
export type SystemFolder = (typeof FOLDERS)[number]
export type Folder = SystemFolder | 'custom'

export const FOLDER_NAMES: Record<Folder, string> = {
  inbox: 'Inbox',
  snoozed: 'Snoozed',
  drafts: 'Drafts',
  scheduled: 'Scheduled',
  sent: 'Sent',
  archive: 'Archive',
  junk: 'Junk',
  trash: 'Trash',
  custom: 'Folder',
}

/**
 * Folders a message can be moved into by hand (drafts and sent fill themselves;
 * Snoozed and Scheduled hold messages until a time, and are Chatter's own: they
 * aren't folders on an IMAP server).
 */
export const MOVE_TARGETS: Folder[] = ['inbox', 'archive', 'junk', 'trash']

export function isFolder(value: unknown): value is SystemFolder {
  return typeof value === 'string' && (FOLDERS as readonly string[]).includes(value)
}

/**
 * What the app's list can show: a folder, a label's messages ("label-12":
 * every folder but Trash and Junk), or one mailbox's own Inbox
 * ("account-5", or "account--5" for a mailbox kept on this computer).
 */
export type ListFolder = SystemFolder | `label-${number}` | `folder-${number}` | `account-${number}`

/** The mail account whose own Inbox a list shows, or null. */
export function accountOfList(list: string): number | null {
  const match = /^account-(-?\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}

/** The folder of your own a list shows ("folder-3"), or null. */
export function customFolderOfList(list: string): number | null {
  const match = /^folder-(\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}

/** The label a list shows, or null for a folder. */
export function labelOfList(list: string): number | null {
  const match = /^label-(\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}
