import db from '@adonisjs/lucid/services/db'
import type Message from '#models/mail/message'

/** The ids of the labels a message has now. */
export async function labelIdsOf(message: Message) {
  const rows: { label_id: number }[] = await db
    .from('mail_message_labels')
    .where('message_id', message.id)
    .select('label_id')
  return rows.map((row) => Number(row.label_id))
}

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
