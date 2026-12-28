import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import Label from '#models/mail/label'
import { labelValidator } from '#validators/mail/message'
import ProtonFolders from '#services/mail/proton_mail/proton_folders'

function labelJson(label: Label, counts?: Map<number, { total: number; unread: number }>) {
  return {
    id: label.id,
    name: label.name,
    color: label.color,
    total: counts?.get(label.id)?.total ?? 0,
    unread: counts?.get(label.id)?.unread ?? 0,
  }
}

/**
 * Labels (tags): names of your own, with a color, that messages carry in
 * any folder. Each label also lists its messages (the sidebar), counted
 * here without Trash and Junk.
 */
export default class LabelsController {
  async index({ auth }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const labels = await Label.query().where('userId', userId).orderBy('name')
    const rows: { label_id: number; total: number | string; unread: number | string }[] = await db
      .from('mail_message_labels')
      .join('mail_messages', 'mail_messages.id', 'mail_message_labels.message_id')
      .where('mail_messages.user_id', userId)
      .whereNotIn('mail_messages.folder', ['trash', 'junk'])
      .groupBy('mail_message_labels.label_id')
      .select('mail_message_labels.label_id')
      .count('* as total')
      .select(db.raw('sum(case when mail_messages.is_read then 0 else 1 end) as unread'))
    const counts = new Map(
      rows.map((row) => [
        Number(row.label_id),
        { total: Number(row.total), unread: Number(row.unread ?? 0) },
      ])
    )
    return { labels: labels.map((label) => labelJson(label, counts)) }
  }

  async store({ auth, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { name, color } = await request.validateUsing(labelValidator)
    const existing = await Label.query().where('userId', userId).where('name', name).first()
    if (existing) {
      return response.unprocessableEntity({
        errors: [{ field: 'name', message: 'You already have a label with that name.' }],
      })
    }
    const label = await Label.create({ userId, name, color })
    return response.created({ label: labelJson(label) })
  }

  async update({ auth, params, request, response }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const label = await this.find(userId, params.id)
    const { name, color } = await request.validateUsing(labelValidator)
    const clash = await Label.query()
      .where('userId', userId)
      .where('name', name)
      .whereNot('id', label.id)
      .first()
    if (clash) {
      return response.unprocessableEntity({
        errors: [{ field: 'name', message: 'You already have a label with that name.' }],
      })
    }
    const was = label.name
    label.merge({ name, color })
    await label.save()
    // A Proton label of the same name is renamed at Proton too.
    ProtonFolders.queueRename(userId, was, name)
    return { label: labelJson(label) }
  }

  /** The label goes; its messages stay where they are. At Proton too. */
  async destroy({ auth, params }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const label = await this.find(userId, params.id)
    await label.delete()
    ProtonFolders.queueDelete(userId, label.name)
    return { deleted: true }
  }

  private find(userId: number, id: unknown) {
    return Label.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
