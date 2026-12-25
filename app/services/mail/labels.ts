import db from '@adonisjs/lucid/services/db'
import type Message from '#models/mail/message'

/**
 * The labels on each of these messages, for the list (as ids: the app
 * knows each label's name and color). Kept in `$extras.labelIds`, which
 * listItem reads.
 */
export async function withLabelIds<T extends Message>(messages: T[]) {
  if (!messages.length) return messages
  const rows: { message_id: number; label_id: number }[] = await db
    .from('mail_message_labels')
    .whereIn(
      'message_id',
      messages.map((m) => m.id)
    )
    .select('message_id', 'label_id')
  const byMessage = new Map<number, number[]>()
  for (const row of rows) {
    const list = byMessage.get(Number(row.message_id)) ?? []
    list.push(Number(row.label_id))
    byMessage.set(Number(row.message_id), list)
  }
  for (const message of messages) {
    message.$extras.labelIds = (byMessage.get(message.id) ?? []).sort((a, b) => a - b)
  }
  return messages
}
