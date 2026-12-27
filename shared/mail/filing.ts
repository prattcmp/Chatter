/**
 * What happens to a message when it's moved, flagged, snoozed or muted, or a
 * rule does something with it. The server does this to the mail it keeps, and
 * a person's own devices to their Private mail (shared/mail/private), so it's
 * the same wherever a mailbox is.
 */
import type { FlagColor } from './flags.js'
import type { Folder } from './folders.js'
import type { RuleAction } from './rules.js'

/** `Time`: how whoever keeps the message writes down a time. */
export type Filed<Time = unknown> = {
  folder: Folder
  previousFolder: Folder | null
  customFolderId: number | null
  snoozedUntil: Time | null
  isRead: boolean
  isStarred: boolean
  flagColor: FlagColor | null
  isMuted: boolean
}

export function moveTo(message: Filed, folder: Folder, customFolderId?: number) {
  message.previousFolder = folder === 'trash' ? message.folder : null
  // Out of Trash, a message from one of your folders goes back to that folder.
  if (folder === 'trash' && message.folder !== 'custom') message.customFolderId = null
  message.folder = folder
  if (folder === 'custom') message.customFolderId = customFolderId ?? message.customFolderId
  else if (folder !== 'trash') message.customFolderId = null
  if (folder !== 'snoozed') message.snoozedUntil = null
}

/** Whether moving it there changes anything. */
export const isElsewhere = (message: Filed, folder: Folder, customFolderId?: number) =>
  folder !== message.folder || (folder === 'custom' && customFolderId !== message.customFolderId)

/** Out of Trash, back to where it was. False: it isn't there. */
export function restoreFrom(message: Filed) {
  if (message.folder !== 'trash') return false
  const back = message.previousFolder ?? 'inbox'
  // A folder of your own that has since been deleted: the Inbox instead.
  message.folder = back === 'custom' && !message.customFolderId ? 'inbox' : back
  message.previousFolder = null
  return true
}

/** Flags it (in `color`, or the color it had, or red) or takes the flag off. */
export function setFlag(message: Filed, on: boolean, color?: FlagColor) {
  message.isStarred = on
  message.flagColor = on ? (color ?? message.flagColor ?? 'red') : null
}

/** Puts a received message in Snoozed until a time. False if it can't be snoozed. */
export function snoozeUntil<Time>(message: Filed<Time>, until: Time) {
  if (!['inbox', 'archive', 'junk', 'snoozed'].includes(message.folder)) return false
  message.previousFolder = null
  message.folder = 'snoozed'
  message.snoozedUntil = until
  return true
}

/** Its time has come: back to the Inbox, unread. */
export function wakeUp(message: Filed) {
  message.folder = 'inbox'
  message.previousFolder = null
  message.snoozedUntil = null
  message.isRead = false
}

/** True: it left the Inbox for Archive. */
export function mute(message: Filed, muted: boolean) {
  message.isMuted = muted
  const leaves = muted && message.folder === 'inbox'
  if (leaves) moveTo(message, 'archive')
  return leaves
}

/**
 * Does what a rule says to a message. `mine`: the person's own labels and
 * folders. One that's gone since is passed over.
 */
export function applyActions(
  actions: RuleAction[],
  message: Filed,
  mine: { label(id: number): boolean; folder(id: number): boolean }
) {
  let changed = false
  let moved = false
  const labels: number[] = []
  for (const action of actions) {
    if (action.type === 'mark_read' && !message.isRead) {
      message.isRead = true
      changed = true
    } else if (action.type === 'star' && !message.isStarred) {
      setFlag(message, true)
      changed = true
    } else if (action.type === 'label' && mine.label(action.labelId)) {
      labels.push(action.labelId)
      changed = true
    } else if (action.type === 'move') {
      const own = action.folder === 'custom' ? action.customFolderId : undefined
      if (own !== undefined && !mine.folder(own)) continue
      if (!isElsewhere(message, action.folder, own)) continue
      moveTo(message, action.folder, own)
      moved = true
      changed = true
    }
  }
  return { changed, moved, labels }
}
