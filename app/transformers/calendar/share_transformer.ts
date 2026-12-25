import type CalendarShare from '#models/calendar/calendar_share'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class ShareTransformer extends BaseTransformer<CalendarShare> {
  toObject() {
    const s = this.resource
    return {
      id: s.id,
      email: s.email,
      role: s.role,
      createdAt: s.createdAt.toUTC().toISO()!,
    }
  }
}
