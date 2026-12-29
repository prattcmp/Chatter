import type { MailVault } from '../vault/vault.js'
import type { MailboxRecord, MessageRecord } from './records.js'

/**
 * Unread Private mail in the unified Inbox, for the iPhone app's icon while
 * no page is open. The same as `Shown.counts()` has for that folder, without
 * counting all the others.
 */
export function inboxUnread(vault: MailVault) {
  const leftOut = new Set<string>()
  for (const [name, box] of vault.all<MailboxRecord>('mailbox')) {
    if (!box.inUnifiedInbox) leftOut.add(name)
  }
  let unread = 0
  for (const [, m] of vault.all<MessageRecord>('message')) {
    if (m.folder !== 'inbox' || m.isRead) continue
    // An answer to an invite, on its way: not shown (Shown.messages).
    if (m.quiet && !m.sendError && !m.sending?.unsure) continue
    if (!m.mailbox || !leftOut.has(m.mailbox)) unread++
  }
  return unread
}
