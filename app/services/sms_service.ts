import { DateTime } from 'luxon'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { sqlTime, transact } from '#services/database'
import { BirdFailure, birdSms, birdVerify } from '#services/bird_verify'
import { phoneCountry } from '#shared/phone'

export type Sms = { to: string; body: string }
/**
 * 'code': proving a number is yours; 'login': signing in or up with a phone
 * number; 'signin': two-factor codes; 'notice': telling a number something.
 */
export type SmsPurpose = 'code' | 'login' | 'signin' | 'notice'

/** Texts are billed by the segment: 160 plain characters, or 153 each when there are more. */
const segmentsOf = (body: string) => (body.length <= 160 ? 1 : Math.ceil(body.length / 153))

/**
 * Texts codes through Bird Verify, up to a monthly budget (`chatter.sms`):
 * a text that would go over it isn't sent. Only US and Canadian numbers can
 * be texted. Verify's wording is fixed, so notices go through Bird's SMS
 * instead, which needs a number of our own (`chatter.sms.from`).
 *
 * Without a Bird key, codes are logged (development) or not sent
 * (production). `fake()` captures them instead, for tests; the budget still
 * applies.
 */
export default class SmsService {
  private static captured: Sms[] | null = null

  /** Whether codes can be texted at all. When not, nothing offers to. */
  static get available() {
    return config.get<string>('chatter.sms.driver') !== 'none'
  }

  /** Whether notices can be texted: codes can, and with Bird there's a number to send from. */
  static get canNotify() {
    return this.available && (!this.usesBird || Boolean(config.get('chatter.sms.from')))
  }

  /** Whether Bird makes and checks the codes, rather than us. */
  static get usesBird() {
    return !this.captured && config.get<string>('chatter.sms.driver') === 'bird'
  }

  /** Budget units used so far this month (UTC). */
  static async usedThisMonth(trx: any = db) {
    const since = sqlTime(DateTime.utc().startOf('month'))
    const [row] = await trx.from('sms_usage').where('sent_at', '>=', since).sum('units as units')
    return Number(row.units ?? 0)
  }

  /**
   * Texts a code to `to` (E.164): Bird's own, or `code` when Bird isn't
   * used. Returns false when it wasn't sent: a country we can't text, this
   * month's budget is spent, or Bird failed.
   */
  static sendCode(to: string, code: string, purpose: SmsPurpose) {
    return this.send(to, purpose, 1, () => this.deliverCode(to, code))
  }

  /**
   * Texts `body` (plain characters only: a curly quote more than doubles the
   * price) to `to`. Returns false when it wasn't sent, as `sendCode` does.
   */
  static sendNotice(to: string, body: string) {
    return this.send(to, 'notice', segmentsOf(body), () => this.deliver(to, body))
  }

  /** Counts a text of `segments` toward the budget and sends it with `deliver`, if it fits. */
  private static async send(
    to: string,
    purpose: SmsPurpose,
    segments: number,
    deliver: () => Promise<void>
  ): Promise<boolean> {
    const country = phoneCountry(to)
    const cost = country && config.get<Record<string, number>>('chatter.sms.costs')[country]
    if (!cost) return false
    const units = cost * segments

    // Counted and recorded in one transaction that runs as if
    // alone, so two sends can't both squeeze in.
    const reserved = await transact(async (trx) => {
      // Each purpose may send only while the month's total is under its
      // ceiling, so the last of the budget is kept for signing in.
      const used = await this.usedThisMonth(trx)
      const ceiling = config.get<Record<SmsPurpose, number>>('chatter.sms.ceilings')[purpose] ?? 0
      if (used + units > ceiling) return null
      const [id] = await trx
        .table('sms_usage')
        .insert({ country, purpose, units, sent_at: sqlTime(DateTime.utc()) })
      return id as number
    })
    if (reserved === null) {
      logger.warn({ country, purpose }, "Text not sent: this month's budget is used up")
      return false
    }

    try {
      await deliver()
      return true
    } catch (error) {
      // Refused, so not billed. If Bird didn't answer, it may have gone out: keep counting it.
      if (!(error instanceof BirdFailure) || error.refused) {
        await db.from('sms_usage').where('id', reserved).delete()
      }
      logger.error({ err: error, country, purpose }, 'Text not sent')
      return false
    }
  }

  private static async deliverCode(to: string, code: string) {
    if (this.usesBird) return birdVerify.send(to)
    return this.deliver(to, `${code} is your Chatter code. It expires in 10 minutes.`)
  }

  private static async deliver(to: string, body: string) {
    if (this.usesBird) return birdSms.send(to, body)
    if (this.captured) this.captured.push({ to, body })
    else if (config.get<string>('chatter.sms.driver') === 'log') {
      logger.info({ to }, `Text message (not sent, no SMS provider set up): ${body}`)
    } else throw new Error('No SMS provider set up (BIRD_API_KEY)')
  }

  /** Captures texts from now on. Returns them, and a function to stop. */
  static fake() {
    const captured: Sms[] = []
    this.captured = captured
    return {
      sent: captured,
      restore: () => {
        this.captured = null
      },
    }
  }
}
