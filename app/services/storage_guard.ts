import { statfs } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import { AnonymousError } from '#services/anonymous'
import DailyBudget from '#services/daily_budget'
import { networkOf } from '#services/network'

/** How long a free-space reading is trusted before looking again. */
const RECHECK_MS = 30_000

/**
 * Keeps anonymous uploads (vaults, images, videos) from filling the disk.
 *
 * Passes can't be tied to an account, so a free account's 300 passes a day
 * could otherwise store hundreds of GB. Two limits stop that:
 *
 * - each network (see networkOf) may add `chatter.storage.dailyBytesPerNetwork`
 *   a day, counted in memory like the gateway's other limits;
 * - nothing new is stored while the disk holding the database has less than
 *   `chatter.storage.minFreeBytes` free, so the service keeps working for
 *   reading and chatting instead of failing outright.
 */
export default class StorageGuard {
  private static perNetwork = new DailyBudget(() =>
    config.get<number>('chatter.storage.dailyBytesPerNetwork')
  )
  private static checkedAt = 0
  private static full = false

  /** Refuses (507) while the disk is nearly full. */
  static async ensureRoom() {
    if (Date.now() - this.checkedAt > RECHECK_MS) {
      this.checkedAt = Date.now()
      this.full = (await this.freeBytes()) < config.get<number>('chatter.storage.minFreeBytes')
      if (this.full) logger.error('Disk nearly full: new anonymous uploads are refused')
    }
    if (this.full) throw new AnonymousError(507, 'storage_full')
  }

  /** Counts `bytes` against the caller's network for today, or refuses (429). */
  static charge(ip: string, bytes: number) {
    if (!this.perNetwork.take(networkOf(ip), bytes)) {
      throw new AnonymousError(429, 'storage_quota')
    }
  }

  /** Gives back what `charge` took for an upload that wasn't stored after all. */
  static refund(ip: string, bytes: number) {
    this.perNetwork.giveBack(networkOf(ip), bytes)
  }

  /** Free bytes where the database lives (unknown counts as plenty). */
  private static async freeBytes() {
    try {
      const stats = await statfs(app.tmpPath())
      return Number(stats.bavail) * Number(stats.bsize)
    } catch {
      return Number.POSITIVE_INFINITY
    }
  }

  /** Forgets the last reading (tests change the threshold). */
  static recheck() {
    this.checkedAt = 0
  }
}
