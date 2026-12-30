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
 * every folder but Trash and Junk), a folder of your own ("folder-3"), or
 * one mailbox's own Inbox ("account-5"). What's only on this computer (the
 * desktop app) has a negative id: "folder--3", "account--5".
 */
export type ListFolder = SystemFolder | `label-${number}` | `folder-${number}` | `account-${number}`

/** The lists above and a message's or draft's id, as the Email tab's addresses take them (frontend/mail/routes.ts). */
export const LIST_PATTERN = `${FOLDERS.join('|')}|label-\\d+|folder--?\\d+|account--?\\d+`
export const MESSAGE_ID_PATTERN = '-?\\d+'

/** The list open at one of the Email tab's addresses ("archive" at /mail/archive/7), or null. */
export function listAt(path: string) {
  const [, list] = path.match(`^/mail/(${LIST_PATTERN})(?:[/?#]|$)`) ?? []
  return (list as ListFolder | undefined) ?? null
}

/**
 * The list a message is in: its folder, the folder of your own it's in, or
 * its own mailbox if that's left out of the unified Inbox (`leftOut`).
 */
export function listOf(
  message: { folder: Folder; mailAccountId?: number | null; customFolderId?: number | null },
  leftOut: number[] = []
): ListFolder {
  const { folder, mailAccountId, customFolderId } = message
  if (folder === 'custom') return customFolderId ? `folder-${customFolderId}` : 'inbox'
  return folder === 'inbox' && mailAccountId && leftOut.includes(mailAccountId)
    ? `account-${mailAccountId}`
    : folder
}

/** The mail account whose own Inbox a list shows, or null. */
export function accountOfList(list: string): number | null {
  const match = /^account-(-?\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}

/** The folder of your own a list shows ("folder-3", or "folder--3" for one only on this computer), or null. */
export function customFolderOfList(list: string): number | null {
  const match = /^folder-(-?\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}

/** The label a list shows, or null for a folder. */
export function labelOfList(list: string): number | null {
  const match = /^label-(\d+)$/.exec(list)
  return match ? Number(match[1]) : null
}
