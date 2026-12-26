import { readFile, unlink } from 'node:fs/promises'
import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { FLAG_COLORS } from '#shared/mail/flags'
import { MAX_FILE } from '#shared/mail/courier'
import CourierService, { CourierError } from '#services/mail/courier_service'
import MailDeviceService from '#services/mail/mail_device_service'
import type MailAccount from '#models/mail/mail_account'
import type MailDevice from '#models/mail/mail_device'
import { HASH, fileMeta, hash, instant, parts, seal } from '#validators/mail/sealed'

const count = () => vine.number().withoutDecimals().min(0).max(Number.MAX_SAFE_INTEGER)
const id = () => vine.number().withoutDecimals().positive()
const uid = () => count().max(0xffffffff)
const path = () => vine.string().minLength(1).maxLength(500)
const marks = () => ({
  isRead: vine.boolean(),
  isStarred: vine.boolean(),
  flagColor: vine.enum(FLAG_COLORS).nullable(),
})
const foldersValidator = vine.create({
  folders: vine
    .array(
      vine.object({
        path: path(),
        name: vine.string().maxLength(500),
        specialUse: vine.string().maxLength(40).optional(),
        flags: vine.array(vine.string().maxLength(100)).maxLength(50),
      })
    )
    .maxLength(2000),
})
const cursorValidator = vine.create({
  uidValidity: uid().nullable(),
  lastUid: uid().nullable(),
  oldestUid: uid().nullable(),
  backfilled: vine.boolean(),
})
const seenValidator = vine.create({
  changed: vine.array(vine.object({ id: id(), ...marks() })).maxLength(1000),
  gone: vine.array(id()).maxLength(1000),
})
const uploadParts = () => ({
  ...parts(),
  messageId: hash(),
  threadKey: hash(),
  date: instant().nullable(),
  size: count(),
  marks: vine.object(marks()),
  history: vine.boolean(),
  rules: vine.array(id()).maxLength(500),
  waiting: vine.array(id()).maxLength(500),
  files: vine
    .array(vine.object({ seal: seal(), meta: fileMeta(), size: count().max(MAX_FILE) }))
    .maxLength(500),
})
const messageValidator = vine.create({ ...uploadParts(), uid: uid() })
/* The website: what it finds in the provider's own Inbox (WebsiteStart). */
const inboxUploadValidator = vine.create(uploadParts())
const inInboxValidator = vine.create({
  messageIds: vine.array(vine.string().regex(HASH)).maxLength(100),
})
const markedValidator = vine.create({
  changed: vine.array(vine.object({ id: id(), ...marks() })).maxLength(100),
})
const doneValidator = vine.create({
  version: count(),
  // The website may not know the path.
  to: vine.object({ path: path().nullable(), uid: uid().nullable() }).nullable(),
})
const endValidator = vine.create({ problem: vine.string().maxLength(1000).nullable() })

/** A sealed file is this much longer than the file: its IV and tag. */
const SEAL_BYTES = 28

/**
 * Mailboxes a person's own devices fetch, for the device doing it
 * (CourierService). It signs in with its own key (MailDeviceService), not the
 * app's session, because it also works while the app is closed.
 */
export default class CourierController {
  private async as(
    ctx: HttpContext,
    work: (account: MailAccount, device: MailDevice) => Promise<unknown>
  ) {
    const { request, response, params } = ctx
    response.header('Cache-Control', 'no-store')
    const device = await MailDeviceService.fromRequest(request)
    if (!device) return response.unauthorized({ error: 'This device is signed out.' })
    try {
      const account = await CourierService.account(device, Number(params.account))
      // Beginning takes the mailbox on. Everything after only goes on with it.
      if (!ctx.route?.name?.startsWith('mail.courier.begin'))
        await CourierService.take(device, account)
      return (await work(account, device)) ?? { ok: true }
    } catch (error) {
      if (!(error instanceof CourierError)) throw error
      return response.status(error.status).send({ code: error.code, error: error.message })
    }
  }

  begin(ctx: HttpContext) {
    return this.as(ctx, (account, device) => CourierService.begin(device, account))
  }

  /** The website, while it's open: it only looks at the Inbox, through the provider's own service. */
  beginWebsite(ctx: HttpContext) {
    return this.as(ctx, (account, device) => CourierService.beginWebsite(device, account))
  }

  inInbox(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const { messageIds } = await ctx.request.validateUsing(inInboxValidator)
      return { messages: await CourierService.inInbox(account, messageIds) }
    })
  }

  marked(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const { changed } = await ctx.request.validateUsing(markedValidator)
      await CourierService.marked(account, changed)
    })
  }

  storeFound(ctx: HttpContext) {
    return this.as(ctx, async (account) =>
      CourierService.storeFound(account, await ctx.request.validateUsing(inboxUploadValidator))
    )
  }

  end(ctx: HttpContext) {
    return this.as(ctx, async (account, device) => {
      const { problem } = await ctx.request.validateUsing(endValidator)
      await CourierService.end(device, account, problem)
    })
  }

  folders(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const { folders } = await ctx.request.validateUsing(foldersValidator)
      const listed = folders.map((folder) => ({ ...folder, flags: new Set(folder.flags) }))
      return { folders: await CourierService.folders(account, listed) }
    })
  }

  cursor(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const cursor = await ctx.request.validateUsing(cursorValidator)
      const folder = await CourierService.folder(account, Number(ctx.params.folder))
      await CourierService.moveCursor(account, folder, cursor)
    })
  }

  known(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const folder = await CourierService.folder(account, Number(ctx.params.folder))
      return { messages: await CourierService.known(account, folder) }
    })
  }

  seen(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const { changed, gone } = await ctx.request.validateUsing(seenValidator)
      const folder = await CourierService.folder(account, Number(ctx.params.folder))
      await CourierService.seen(account, folder, changed, gone)
    })
  }

  store(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const upload = await ctx.request.validateUsing(messageValidator)
      const folder = await CourierService.folder(account, Number(ctx.params.folder))
      return CourierService.store(account, folder, upload)
    })
  }

  storeFile(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const upload = ctx.request.file('file', { size: MAX_FILE + SEAL_BYTES })
      if (!upload?.tmpPath) throw new CourierError('No file came.', 422, 'E_NO_FILE')
      try {
        if (!upload.isValid || upload.size < SEAL_BYTES) {
          throw new CourierError('Files can be 25 MB at most.', 422, 'E_FILE_SIZE')
        }
        await CourierService.storeFile(
          account,
          Number(ctx.params.file),
          await readFile(upload.tmpPath)
        )
      } finally {
        await unlink(upload.tmpPath).catch(() => undefined)
      }
    })
  }

  done(ctx: HttpContext) {
    return this.as(ctx, async (account) => {
      const { version, to } = await ctx.request.validateUsing(doneValidator)
      await CourierService.done(account, Number(ctx.params.change), version, to)
    })
  }
}
