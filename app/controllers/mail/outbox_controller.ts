import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { KEYS_CHANGED } from '#controllers/mail/sealed_drafts_controller'
import MailDeviceService from '#services/mail/mail_device_service'
import MailSeal from '#services/mail/mail_seal'
import { futureTime } from '#services/mail/scheduler'
import SealedOutbox from '#services/mail/sealed_outbox'
import { b64 } from '#validators/e2ee'
import { HASH, hash, instant, parts } from '#validators/mail/sealed'

const claim = () => b64(32)

const scheduleValidator = vine.create({
  ...parts(),
  messageId: hash(),
  threadKey: hash(),
  /** ISO 8601. Without it, in `delay` seconds (to undo). */
  sendAt: vine.string().maxLength(40).optional(),
  delay: vine.number().min(0).max(60).optional(),
})
const claimValidator = vine.create({ claim: claim(), salt: vine.string().maxLength(100) })
const releaseValidator = vine.create({
  claim: claim(),
  /** Null: it waits for another try. */
  error: vine.string().maxLength(1000).nullable(),
})
const unsureValidator = vine.create({ claim: claim() })
const sentValidator = vine.create({
  claim: claim(),
  date: instant(),
  // The provider gave it another Message-ID than it was handed.
  messageId: vine.string().regex(HASH).optional(),
})

const LATE = { code: 'E_TOO_LATE', error: 'This message changed on another device.' }

/**
 * Mail that people's own devices send, each message by one of them
 * (SealedOutbox). The app's page says what goes and when. The device sending
 * it signs in with its own key (MailDeviceService), since it also does while
 * the app is closed.
 */
export default class OutboxController {
  async index({ auth }: HttpContext) {
    return { messages: await SealedOutbox.list(auth.getUserOrFail().id) }
  }

  /** Send, or send later: it waits here, sealed, with only its time to be read. */
  async schedule({ auth, params, request, response }: HttpContext) {
    const { id: userId } = auth.getUserOrFail()
    const { sendAt, delay = 0, ...sealed } = await request.validateUsing(scheduleValidator)
    if (!(await MailSeal.sealedToOwn(userId, [sealed.seal]))) return response.conflict(KEYS_CHANGED)
    const at = sendAt === undefined ? DateTime.now().plus({ seconds: delay }) : futureTime(sendAt)
    if (!at) {
      return response.unprocessableEntity({
        errors: [{ field: 'sendAt', message: 'Pick a time in the future.' }],
      })
    }
    const draft = await Message.query()
      .where('userId', userId)
      .where('id', Number(params.id))
      .firstOrFail()
    const account = await MailAccount.find(draft.mailAccountId ?? 0)
    if (!account?.byDevices) {
      return response.conflict({ error: 'This server sends that mailbox’s mail.' })
    }
    const waits = await SealedOutbox.schedule(userId, draft.id, at, {
      seal_key: sealed.seal.key,
      seal_salt: sealed.seal.salt,
      sealed_head: sealed.head,
      sealed_text: sealed.text,
      sealed_body: sealed.body,
      message_id: sealed.messageId,
      thread_key: sealed.threadKey,
    })
    return waits ? { ok: true } : response.conflict(LATE)
  }

  /** Nobody could tell whether it went. Its owner looked: it did. */
  went({ auth, params, response }: HttpContext) {
    return this.done(response, SealedOutbox.sent(auth.getUserOrFail().id, Number(params.id), null))
  }

  /** It didn't, and they have it back to send again. */
  again({ auth, params, response }: HttpContext) {
    return this.done(response, SealedOutbox.again(auth.getUserOrFail().id, Number(params.id)))
  }

  /* ----------------------------- For the device ---------------------------- */

  claim(ctx: HttpContext) {
    return this.as(ctx, async (userId, id) => {
      const { claim: by, salt } = await ctx.request.validateUsing(claimValidator)
      const claimed = await SealedOutbox.claim(userId, id, by, salt)
      if (claimed === 'yes') return { ok: true }
      const code = claimed === 'early' ? 'E_NOT_YET' : 'E_CLAIMED'
      return ctx.response.conflict({ code, error: 'Not this device’s to send.' })
    })
  }

  release(ctx: HttpContext) {
    return this.as(ctx, async (userId, id) => {
      const { claim: by, error } = await ctx.request.validateUsing(releaseValidator)
      return this.done(ctx.response, SealedOutbox.release(userId, id, by, error))
    })
  }

  unsure(ctx: HttpContext) {
    return this.as(ctx, async (userId, id) => {
      const { claim: by } = await ctx.request.validateUsing(unsureValidator)
      return this.done(ctx.response, SealedOutbox.unsure(userId, id, by))
    })
  }

  sent(ctx: HttpContext) {
    return this.as(ctx, async (userId, id) => {
      const { claim: by, date, messageId } = await ctx.request.validateUsing(sentValidator)
      const at = DateTime.fromISO(date)
      return this.done(ctx.response, SealedOutbox.sent(userId, id, by, at, messageId))
    })
  }

  private async as(ctx: HttpContext, work: (userId: number, id: number) => Promise<unknown>) {
    const device = await MailDeviceService.fromRequest(ctx.request)
    if (!device) return ctx.response.unauthorized({ error: 'This device is signed out.' })
    return work(device.userId, Number(ctx.params.id))
  }

  private async done(response: HttpContext['response'], changed: Promise<boolean>) {
    return (await changed) ? { ok: true } : response.conflict(LATE)
  }
}
