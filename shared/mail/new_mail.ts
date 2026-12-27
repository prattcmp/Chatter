/**
 * Which messages are new since the last look, for new-mail notifications
 * (frontend/mail/lib/notifications.ts). Pure, so it's tested on its own.
 */
import { isVaultNumber } from './vault/seal.js'

export class NewMail<M extends { id: number; isRead: boolean; date?: string }> {
  /**
   * The newest message seen so far, by id and by date. Mailboxes kept on the
   * computer (the desktop app) count for themselves: their messages have
   * negative ids.
   */
  private seen = { server: 0, local: 0 }
  private newest = { server: 0, local: 0 }
  /** Private mail's ids say nothing of which is newer: those listed so far, and the newest's date. */
  private known: Set<number> | null = null
  private latest = 0

  /** Starts over: what's there now isn't new, only what comes after. */
  forget() {
    this.seen = { server: 0, local: 0 }
    this.newest = { server: 0, local: 0 }
    this.known = null
    this.latest = 0
  }

  /**
   * The unread ones that weren't there last time. The first look only notes
   * where things stand. Older mail brought in from a mailbox's history
   * (newest first, in batches) gets new ids too, but it's dated before what
   * was already seen, so it doesn't count.
   */
  look(all: M[]): M[] {
    const messages = all.filter((m) => !isVaultNumber(m.id))
    const when = (m: M) => (m.date ? Date.parse(m.date) || 0 : null)
    const fresh: M[] = []
    for (const side of ['server', 'local'] as const) {
      const here = messages.filter((m) => m.id < 0 === (side === 'local'))
      const seen = this.seen[side]
      const newest = this.newest[side]
      if (seen) {
        fresh.push(
          ...here.filter((m) => {
            const date = when(m)
            return Math.abs(m.id) > seen && !m.isRead && (date === null || date >= newest)
          })
        )
      }
      this.seen[side] = here.reduce((max, m) => Math.max(max, Math.abs(m.id)), seen)
      this.newest[side] = here.reduce((max, m) => Math.max(max, when(m) ?? 0), newest)
    }
    fresh.push(...this.lookAtPrivate(all.filter((m) => isVaultNumber(m.id))))
    return fresh
  }

  private lookAtPrivate(messages: M[]) {
    const known = this.known
    if (!known && !messages.length) return []
    const date = (m: M) => Date.parse(m.date ?? '') || 0
    const fresh = known
      ? messages.filter((m) => !known.has(m.id) && !m.isRead && date(m) >= this.latest)
      : []
    this.known = new Set([...(known ?? []), ...messages.map((m) => m.id)])
    this.latest = Math.max(this.latest, ...messages.map(date))
    return fresh
  }
}
