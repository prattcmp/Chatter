/**
 * Which messages are new since the last look, for new-mail notifications
 * (frontend/mail/lib/notifications.ts). Pure, so it's tested on its own.
 */
export class NewMail<M extends { id: number; isRead: boolean }> {
  /**
   * The newest message seen so far. Mailboxes kept on the computer (the
   * desktop app) count for themselves: their messages have negative ids.
   */
  private seen = { server: 0, local: 0 }

  /** Starts over: what's there now isn't new, only what comes after. */
  forget() {
    this.seen = { server: 0, local: 0 }
  }

  /** The unread ones that weren't there last time. The first look only notes where things stand. */
  look(messages: M[]): M[] {
    const fresh: M[] = []
    for (const side of ['server', 'local'] as const) {
      const here = messages.filter((m) => m.id < 0 === (side === 'local'))
      const seen = this.seen[side]
      if (seen) fresh.push(...here.filter((m) => Math.abs(m.id) > seen && !m.isRead))
      this.seen[side] = here.reduce((max, m) => Math.max(max, Math.abs(m.id)), seen)
    }
    return fresh
  }
}
