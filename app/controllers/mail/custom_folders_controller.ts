import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import CustomFolder from '#models/mail/custom_folder'
import MailAccountFolder from '#models/mail/mail_account_folder'
import Message from '#models/mail/message'
import ImapWriter from '#services/mail/imap_writer'
import { customFolderValidator } from '#validators/mail/message'

function folderJson(folder: CustomFolder, counts?: Map<number, { total: number; unread: number }>) {
  return {
    id: folder.id,
    name: folder.name,
    total: counts?.get(folder.id)?.total ?? 0,
    unread: counts?.get(folder.id)?.unread ?? 0,
  }
}

/**
 * Folders of your own. A folder on a mail account's IMAP server becomes one
 * of these when it syncs (app/services/mail_sync_service.ts), and moving a
 * message from that account into one makes the folder on the server if
 * it isn't there (app/services/imap_writer.ts).
 */
export default class CustomFoldersController {
  async index({ auth }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const folders = await CustomFolder.query().where('userId', userId).orderBy('name')
    const rows: { custom_folder_id: number; total: number | string; unread: number | string }[] =
      await db
        .from('mail_messages')
        .where('user_id', userId)
        .where('folder', 'custom')
        .whereNotNull('custom_folder_id')
        .groupBy('custom_folder_id')
        .select('custom_folder_id')
        .count('* as total')
        .select(db.raw('sum(case when is_read then 0 else 1 end) as unread'))
    const counts = new Map(
      rows.map((row) => [
        Number(row.custom_folder_id),
        { total: Number(row.total), unread: Number(row.unread ?? 0) },
      ])
    )
    return { folders: folders.map((folder) => folderJson(folder, counts)) }
  }

  async store({ auth, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { name } = await request.validateUsing(customFolderValidator)
    if (await this.taken(userId, name)) {
      return response.unprocessableEntity({
        errors: [{ field: 'name', message: 'You already have a folder with that name.' }],
      })
    }
    const folder = await CustomFolder.create({ userId, name })
    return response.created({ folder: folderJson(folder) })
  }

  /** A new name in Chatter (its folders on IMAP servers keep theirs, and stay linked). */
  async update({ auth, params, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const folder = await this.find(userId, params.id)
    const { name } = await request.validateUsing(customFolderValidator)
    if (await this.taken(userId, name, folder.id)) {
      return response.unprocessableEntity({
        errors: [{ field: 'name', message: 'You already have a folder with that name.' }],
      })
    }
    folder.name = name
    await folder.save()
    return { folder: folderJson(folder) }
  }

  /**
   * The folder goes; its messages move to Archive (on IMAP servers too).
   * A folder on a server isn't deleted there (it may hold older mail than
   * Chatter has); sync just stops bringing it back.
   */
  async destroy({ auth, params }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const folder = await this.find(userId, params.id)
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', 'custom')
      .where('customFolderId', folder.id)
    for (const message of messages) {
      message.merge({ folder: 'archive', customFolderId: null })
      await message.save()
      ImapWriter.queueSync(message, { moved: true })
    }
    await MailAccountFolder.query()
      .where('customFolderId', folder.id)
      .update({ ignored: true, customFolderId: null })
    await folder.delete()
    return { deleted: true, moved: messages.length }
  }

  private async taken(userId: number, name: string, except?: number) {
    const query = CustomFolder.query().where('userId', userId).where('name', name)
    if (except) query.whereNot('id', except)
    return Boolean(await query.first())
  }

  private find(userId: number, id: unknown) {
    return CustomFolder.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
