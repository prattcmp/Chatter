import { readFile, unlink } from 'node:fs/promises'
import { DateTime } from 'luxon'
import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MAX_FILE } from '#shared/mail/courier'
import type { Seal } from '#shared/e2ee/mail'
import Attachment from '#models/mail/attachment'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { loadFiles } from '#services/mail/mailbox_view'
import { fullMessage, sealedFile } from '#services/mail/message_presenter'
import MailSeal from '#services/mail/mail_seal'
import { fileMeta, parts, seal } from '#validators/mail/sealed'

const from = () => vine.number().withoutDecimals().positive().nullable()

const draftValidator = vine.create({ ...parts(), from: from() })
const fileValidator = vine.create({ seal: vine.string().maxLength(3000), meta: fileMeta() })
const sealShape = vine.create({ seal: seal() })
const answerValidator = vine.create({
  response: vine.enum(['accepted', 'tentative', 'declined'] as const),
})

/** A sealed file is this much longer than the file: its IV and tag. */
const SEAL_BYTES = 28

type Parts = { seal: Seal; head: string; text: string; body: string }

/**
 * Drafts that a device seals before they're saved here, for people with a
 * mailbox that only their devices fetch and send from: this server never has
 * what they write in readable form. Such a device also sends them itself
 * (OutboxController).
 *
 * The sealed parts are as MailSeal makes them, so everything that reads a
 * draft, on the device or here with its keys, does as with any other.
 */
export default class SealedDraftsController {
  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { from: account, ...sealed } = await request.validateUsing(draftValidator)
    if (!(await this.ours(user.id, sealed.seal))) return response.conflict(KEYS_CHANGED)
    const draft = new Message()
    draft.fill({
      userId: user.id,
      folder: 'drafts',
      isRead: true,
      isStarred: false,
      source: 'composed',
      ...EMPTY,
    })
    await this.write(draft, sealed, await this.accountOf(user.id, account))
    return response.created({ message: await this.shown(draft) })
  }

  async update({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { from: fromId, ...sealed } = await request.validateUsing(draftValidator)
    if (!(await this.ours(user.id, sealed.seal))) return response.conflict(KEYS_CHANGED)
    const account = await this.accountOf(user.id, fromId)
    // Not one that another device is just sending: what goes is what it has.
    const draft = await db.transaction(async (trx) => {
      const locked = await this.find(user.id, params.id, trx)
      await this.write(locked, sealed, account)
      return locked
    })
    return { message: await this.shown(draft) }
  }

  /** A file on a draft: sealed, with its name and kind sealed too. */
  async attach({ auth, params, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const draft = await this.find(user.id, params.id)
    const upload = request.file('file', { size: MAX_FILE + SEAL_BYTES })
    if (!upload?.tmpPath) {
      return response.unprocessableEntity({
        errors: [{ field: 'file', message: 'Choose a file.' }],
      })
    }
    try {
      if (!upload.isValid || upload.size < SEAL_BYTES) {
        return response.unprocessableEntity({
          errors: [{ field: 'file', message: 'Files can be 25 MB at most.' }],
        })
      }
      const { seal: text, meta } = await request.validateUsing(fileValidator)
      // In a form, everything is text.
      const { seal: its } = await sealShape.validate({ seal: readJson(text) })
      if (!(await this.ours(user.id, its))) return response.conflict(KEYS_CHANGED)
      const file = MailSeal.accept(new Attachment())
      file.fill({
        messageId: draft.id,
        filename: '',
        contentType: '',
        size: upload.size - SEAL_BYTES,
        sealKey: its.key,
        sealSalt: its.salt,
        sealedMeta: meta,
        content: await readFile(upload.tmpPath),
      })
      await file.save()
      return response.created({ file: sealedFile(file) })
    } finally {
      await unlink(upload.tmpPath).catch(() => undefined)
    }
  }

  /** The device answered an invite itself: this server only keeps what the answer was. */
  async answered({ auth, params, request }: HttpContext) {
    const { response: answer } = await request.validateUsing(answerValidator)
    const message = await Message.query()
      .where('userId', auth.getUserOrFail().id)
      .where('id', Number(params.id))
      .firstOrFail()
    message.inviteResponse = answer
    await message.save()
    return { response: answer }
  }

  private async write(draft: Message, sealed: Parts, account: MailAccount | null) {
    MailSeal.accept(draft).merge({
      ...EMPTY,
      mailAccountId: account?.id ?? null,
      sealKey: sealed.seal.key,
      sealSalt: sealed.seal.salt,
      sealedHead: sealed.head,
      sealedText: sealed.text,
      sealedBody: sealed.body,
      date: DateTime.now(),
    })
    await draft.save()
  }

  private async shown(draft: Message) {
    await loadFiles(draft)
    return fullMessage(draft)
  }

  private ours(userId: number, its: Seal) {
    return MailSeal.sealedToOwn(userId, [its])
  }

  private async accountOf(userId: number, id: number | null | undefined) {
    if (!id) return null
    return MailAccount.query().where('userId', userId).where('id', id).firstOrFail()
  }

  /** Within a transaction, nothing else changes it until that ends. */
  private find(userId: number, id: unknown, client?: TransactionClientContract) {
    const query = Message.query({ client })
      .where('userId', userId)
      .where('id', Number(id))
      .where('folder', 'drafts')
    return (client ? query.forUpdate() : query).firstOrFail()
  }
}

/** The columns that hold what a message says, in one that's sealed. */
const EMPTY = {
  // A new one when it's sent: this isn't what went out before, if anything did.
  messageId: null,
  inReplyTo: null,
  references: null,
  fromName: null,
  fromAddress: null,
  to: [],
  cc: [],
  bcc: [],
  replyTo: [],
  subject: '',
  textBody: '',
  htmlBody: null,
  snippet: '',
}

export const KEYS_CHANGED = {
  code: 'E_MAIL_KEYS',
  error: 'Your encryption keys changed. Open Chatter again on this device.',
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
