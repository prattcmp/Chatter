/**
 * Counts how much of something each key (usually a network, see networkOf)
 * used today, in memory only, and says no once a limit is reached. Like the
 * anonymous gateway's per-minute counter, nothing is stored: a restart
 * starts every count again, which is fine for limits that only stop abuse.
 */
export default class DailyBudget {
  private static all = new Set<DailyBudget>()
  private used = new Map<string, number>()
  private day = ''

  constructor(private readonly limit: () => number) {
    DailyBudget.all.add(this)
  }

  /**
   * Takes `amount` for `key` if it fits in today's limit, and says whether
   * it did. A single amount larger than the whole limit never fits.
   */
  take(key: string, amount = 1) {
    const today = new Date().toISOString().slice(0, 10)
    if (today !== this.day) {
      this.used.clear()
      this.day = today
    }
    const total = (this.used.get(key) ?? 0) + amount
    if (total > this.limit()) return false
    this.used.set(key, total)
    return true
  }

  /** Gives back `amount` taken for something that didn't happen after all. */
  giveBack(key: string, amount = 1) {
    const left = (this.used.get(key) ?? 0) - amount
    if (left > 0) this.used.set(key, left)
    else this.used.delete(key)
  }

  /** Forgets every count (tests start each case clean). */
  static resetAll() {
    for (const budget of this.all) budget.used.clear()
  }
}
