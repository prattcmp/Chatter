import { createHash, randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import Calendar from '#models/calendar/calendar'
import CalendarShare from '#models/calendar/calendar_share'
import env from '#start/env'
import AccessService from '#services/calendar/access_service'
import CalendarService from '#services/calendar/calendar_service'
import SubscriptionService from '#services/calendar/subscription_service'
import { FetchError, normalizeCalendarUrl } from '#services/calendar/fetch_calendar'
import CalendarTransformer from '#transformers/calendar/calendar_transformer'
import ShareTransformer from '#transformers/calendar/share_transformer'
import {
  createCalendarValidator,
  shareValidator,
  updateCalendarValidator,
  updateShareValidator,
} from '#validators/calendar/calendar'
import type { HttpContext } from '@adonisjs/core/http'
import { Exception } from '@adonisjs/core/exceptions'

/** A subscription link, cleaned up, or a 422 that says what's wrong with it. */
function linkOrFail(link: string) {
  try {
    return normalizeCalendarUrl(link)
  } catch (error) {
    throw new Exception(error instanceof FetchError ? error.message : 'That link can’t be used', {
      status: 422,
      code: 'E_BAD_LINK',
    })
  }
}

function notDefault() {
  return new Exception(
    'A subscribed calendar can’t be the default, because its events are read-only',
    {
      status: 422,
      code: 'E_SUBSCRIBED_DEFAULT',
    }
  )
}

export default class CalendarsController {
  async index({ auth, serialize }: HttpContext) {
    const access = await AccessService.all(auth.getUserOrFail())
    return serialize(CalendarTransformer.transform(access))
  }

  async store({ auth, request, response, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const data = await request.validateUsing(createCalendarValidator)

    // A retried create (the app was offline) returns what the first one made.
    if (data.id) {
      const existing = await Calendar.find(data.id)
      if (existing && existing.userId === user.id) {
        return serialize(
          CalendarTransformer.transform({
            calendar: existing,
            role: 'owner',
            share: null,
            owner: null,
          })
        )
      }
      if (existing) throw new Exception('That id is taken', { status: 409, code: 'E_CONFLICT' })
    }

    const sourceUrl = data.sourceUrl ? linkOrFail(data.sourceUrl) : null
    if (sourceUrl && data.isDefault) throw notDefault()

    const calendar = await db.transaction(async (trx) => {
      const count = await Calendar.query({ client: trx })
        .where('userId', user.id)
        .whereNull('deletedAt')
        .count('* as total')
        .first()
      const created = new Calendar()
      created.merge({
        id: data.id ?? randomUUID(),
        userId: user.id,
        name: data.name,
        color: data.color.toLowerCase(),
        isVisible: data.isVisible ?? true,
        isDefault: false,
        position: data.position ?? Number(count?.$extras.total ?? 0),
        sourceUrl,
      })
      if (data.isDefault) await CalendarService.makeDefault(created, trx)
      await created.useTransaction(trx).save()
      return created
    })
    // Read the link now, so the calendar arrives with its events (or says
    // why it couldn't read them).
    if (sourceUrl) await SubscriptionService.refresh(calendar)
    response.status(201)
    return serialize(
      CalendarTransformer.transform({ calendar, role: 'owner', share: null, owner: null })
    )
  }

  /**
   * The owner changes the calendar itself. Someone it's shared with changes
   * only their own settings for it: whether it shows and its color.
   */
  async update({ auth, params, request, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const access = await AccessService.calendar(user, params.id, 'view')
    const data = await request.validateUsing(updateCalendarValidator)
    const { calendar, share } = access

    if (share) {
      if (
        data.name !== undefined ||
        data.isDefault ||
        data.position !== undefined ||
        data.sourceUrl !== undefined
      ) {
        throw new Exception('Only the owner of this calendar can do that', {
          status: 403,
          code: 'E_FORBIDDEN',
        })
      }
      if (data.isVisible !== undefined) share.isVisible = data.isVisible
      if (data.color !== undefined) share.color = data.color.toLowerCase()
      await share.save()
      return serialize(CalendarTransformer.transform(access))
    }

    if (data.isDefault && calendar.sourceUrl) throw notDefault()
    let relink = false
    if (data.sourceUrl !== undefined) {
      if (!calendar.sourceUrl) {
        throw new Exception('Only a subscribed calendar has a link', {
          status: 422,
          code: 'E_NOT_SUBSCRIBED',
        })
      }
      const next = linkOrFail(data.sourceUrl)
      relink = next !== calendar.sourceUrl
      calendar.sourceUrl = next
    }
    await db.transaction(async (trx) => {
      if (data.name !== undefined) calendar.name = data.name
      if (data.color !== undefined) calendar.color = data.color.toLowerCase()
      if (data.isVisible !== undefined) calendar.isVisible = data.isVisible
      if (data.position !== undefined) calendar.position = data.position
      if (data.isDefault === true) await CalendarService.makeDefault(calendar, trx)
      await calendar.useTransaction(trx).save()
    })
    if (relink) await SubscriptionService.refresh(calendar)
    return serialize(CalendarTransformer.transform(access))
  }

  /** Reads a subscribed calendar's link again now. */
  async refresh({ auth, params, serialize }: HttpContext) {
    const access = await AccessService.calendar(auth.getUserOrFail(), params.id, 'view')
    if (!access.calendar.sourceUrl) {
      throw new Exception('Only a subscribed calendar has a link to refresh', {
        status: 422,
        code: 'E_NOT_SUBSCRIBED',
      })
    }
    await SubscriptionService.refresh(access.calendar)
    return serialize(CalendarTransformer.transform(access))
  }

  /** The owner deletes the calendar; someone it's shared with leaves it. */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const access = await AccessService.calendar(user, params.id, 'view')
    if (access.share) {
      await access.share.delete()
      return response.noContent()
    }
    // Keep one calendar of your own to add events to.
    const live = await CalendarService.live(user)
    const own = live.filter((c) => !c.sourceUrl)
    if (!access.calendar.sourceUrl && own.length <= 1) {
      throw new Exception('Keep at least one calendar', { status: 422, code: 'E_LAST_CALENDAR' })
    }
    await db.transaction((trx) => CalendarService.remove(access.calendar, trx))
    return response.noContent()
  }

  /* -------------------------------- Sharing ------------------------------- */

  async shares({ auth, params, serialize }: HttpContext) {
    const { calendar } = await AccessService.calendar(auth.getUserOrFail(), params.id, 'owner')
    const shares = await CalendarShare.query().where('calendarId', calendar.id).orderBy('createdAt')
    return serialize(ShareTransformer.transform(shares))
  }

  /**
   * Shares the calendar with an email address. It waits there as an
   * invitation until whoever signs in with that address says yes (see
   * InvitationService). The reply doesn't tell whether anyone does.
   */
  async share({ auth, params, request, response, serialize }: HttpContext) {
    const user = auth.getUserOrFail()
    const { calendar } = await AccessService.calendar(user, params.id, 'owner')
    const { email, role } = await request.validateUsing(shareValidator)
    const address = email.toLowerCase()
    if (address === user.email?.toLowerCase()) {
      throw new Exception("That's your own email", { status: 422, code: 'E_OWN_EMAIL' })
    }
    const share =
      (await CalendarShare.query()
        .where('calendarId', calendar.id)
        .where('email', address)
        .first()) ??
      new CalendarShare().merge({ calendarId: calendar.id, email: address, isVisible: true })
    share.role = role
    await share.save()
    response.status(201)
    return serialize(ShareTransformer.transform(share))
  }

  async updateShare({ auth, params, request, serialize }: HttpContext) {
    const { calendar } = await AccessService.calendar(auth.getUserOrFail(), params.id, 'owner')
    const { role } = await request.validateUsing(updateShareValidator)
    const share = await CalendarShare.query()
      .where('calendarId', calendar.id)
      .where('id', params.shareId)
      .firstOrFail()
    share.role = role
    await share.save()
    return serialize(ShareTransformer.transform(share))
  }

  async unshare({ auth, params, response }: HttpContext) {
    const { calendar } = await AccessService.calendar(auth.getUserOrFail(), params.id, 'owner')
    await CalendarShare.query()
      .where('calendarId', calendar.id)
      .where('id', params.shareId)
      .delete()
    return response.noContent()
  }

  /* ---------------------------- Private address --------------------------- */

  /**
   * Makes a new secret address for subscribing to the calendar from other
   * apps (any earlier one stops working). It's shown once; only its hash is kept.
   */
  async createFeed({ auth, params }: HttpContext) {
    const { calendar } = await AccessService.calendar(auth.getUserOrFail(), params.id, 'owner')
    const token = randomBytes(24).toString('base64url')
    calendar.feedTokenHash = createHash('sha256').update(token).digest('hex')
    await calendar.save()
    const url = new URL(`/api/calendar/feeds/${token}.ics`, env.get('APP_URL'))
    return { data: { url: url.toString() } }
  }

  async deleteFeed({ auth, params, response }: HttpContext) {
    const { calendar } = await AccessService.calendar(auth.getUserOrFail(), params.id, 'owner')
    calendar.feedTokenHash = null
    await calendar.save()
    return response.noContent()
  }
}
