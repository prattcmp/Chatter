import type { Access } from '#services/calendar/access_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

/**
 * A calendar as the account sees it. For one shared with it, visibility and
 * color are its own settings, and `owner` says whose it is.
 */
export default class CalendarTransformer extends BaseTransformer<Access> {
  toObject() {
    const { calendar: c, role, share, owner } = this.resource
    return {
      id: c.id,
      name: c.name,
      color: share?.color ?? c.color,
      isDefault: role === 'owner' && c.isDefault,
      isVisible: share ? share.isVisible : c.isVisible,
      position: share ? 1000 + c.position : c.position,
      role,
      owner: owner ? { name: owner.fullName, email: owner.email } : null,
      hasFeed: role === 'owner' && !!c.feedTokenHash,
      // A subscribed calendar: read-only events from someone else's link.
      // The link itself can hold a secret, so only its owner sees it.
      subscribed: !!c.sourceUrl,
      sourceUrl: role === 'owner' ? c.sourceUrl : null,
      fetchedAt: c.fetchedAt?.toUTC().toISO() ?? null,
      fetchError: c.fetchError,
      createdAt: c.createdAt.toUTC().toISO()!,
      updatedAt: (share && share.updatedAt > c.updatedAt ? share.updatedAt : c.updatedAt)
        .toUTC()
        .toISO()!,
      deletedAt: c.deletedAt?.toUTC().toISO() ?? null,
    }
  }
}
