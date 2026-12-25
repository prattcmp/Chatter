import type User from '#models/user'
import type Calendar from '#models/calendar/calendar'
import type CalendarShare from '#models/calendar/calendar_share'
import { BaseTransformer } from '@adonisjs/core/transformers'

/** A calendar someone would like to share with you, before you've said yes. */
export default class InvitationTransformer extends BaseTransformer<{
  share: CalendarShare
  calendar: Calendar
  owner: User
}> {
  toObject() {
    const { share, calendar, owner } = this.resource
    return {
      id: share.id,
      role: share.role,
      calendar: { name: calendar.name, color: calendar.color },
      owner: { name: owner.fullName, email: owner.email },
    }
  }
}
