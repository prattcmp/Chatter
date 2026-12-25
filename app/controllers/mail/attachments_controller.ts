import { readFile } from 'node:fs/promises'
import type { HttpContext } from '@adonisjs/core/http'
import Attachment from '#models/mail/attachment'
import Message from '#models/mail/message'
import { MAX_ATTACHMENT_BYTES } from '#services/mail/mail_store'

/** Files on messages: download any, add to and remove from a draft. */
export default class AttachmentsController {
  async show({ auth, params, response }: HttpContext) {
    const file = await this.find(auth.getUserOrFail().id, params.id)
    response.header('Content-Type', file.contentType)
    response.header('Content-Length', String(file.size))
    // Always a download, never shown on this origin: a file is whatever the sender made it.
    response.attachment(file.filename)
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return response.send(Buffer.from(file.content))
  }

  async store({ auth, params, request, response }: HttpContext) {
    const draft = await Message.query()
      .where('userId', auth.getUserOrFail().id)
      .where('id', Number(params.id))
      .where('folder', 'drafts')
      .firstOrFail()
    const upload = request.file('file', { size: MAX_ATTACHMENT_BYTES })
    if (!upload || !upload.tmpPath) {
      return response.unprocessableEntity({
        errors: [{ field: 'file', message: 'Choose a file.' }],
      })
    }
    if (!upload.isValid) {
      return response.unprocessableEntity({
        errors: [{ field: 'file', message: 'Files can be 25 MB at most.' }],
      })
    }
    const file = await draft.related('attachments').create({
      filename: upload.clientName.slice(0, 255),
      contentType:
        upload.headers['content-type'] && typeof upload.headers['content-type'] === 'string'
          ? upload.headers['content-type']
          : 'application/octet-stream',
      size: upload.size,
      contentId: null,
      content: await readFile(upload.tmpPath),
    })
    return response.created({
      attachment: {
        id: file.id,
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        inline: false,
      },
    })
  }

  async destroy({ auth, params, response }: HttpContext) {
    const file = await this.find(auth.getUserOrFail().id, params.id)
    await file.load('message')
    if (file.message.folder !== 'drafts') {
      return response.conflict({ error: 'Only files on a draft can be removed.' })
    }
    await file.delete()
    return { deleted: true }
  }

  private find(userId: number, id: unknown) {
    return Attachment.query()
      .where('id', Number(id))
      .whereHas('message', (message) => message.where('userId', userId))
      .firstOrFail()
  }
}
