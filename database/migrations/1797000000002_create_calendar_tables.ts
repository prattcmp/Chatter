import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * The Calendar tab: calendars, their events, who they're shared with, and
 * each person's alarm settings. Ids are UUIDs made by the app, so it can add
 * things while offline. Deleted rows are kept (deleted_at) so other devices
 * hear about it when they sync. All times are UTC (models/calendar/columns.ts).
 *
 * Not end-to-end encrypted, unlike chats: the server sends calendars to
 * people they're shared with and to other calendar apps.
 */
export default class extends BaseSchema {
  async up() {
    // How the calendar works for each person. Made on their first visit.
    this.schema.createTable('calendar_settings', (table) => {
      table
        .integer('user_id')
        .unsigned()
        .notNullable()
        .primary()
        .references('users.id')
        .onDelete('CASCADE')
      // IANA zone the calendar is shown in, e.g. "America/New_York".
      table.string('time_zone', 64).notNullable()
      // 0 = Sunday, 1 = Monday, 6 = Saturday.
      table.integer('week_start').notNullable()
      // Minutes before a timed event for a new event's reminder; null = none.
      table.integer('default_reminder').nullable()
      // Length of a new timed event, in minutes.
      table.integer('default_duration').notNullable()
      table.dateTime('created_at').notNullable()
      table.dateTime('updated_at').notNullable()
    })

    this.schema.createTable('calendars', (table) => {
      table.string('id', 36).primary()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('name', 80).notNullable()
      table.string('color', 7).notNullable()
      table.boolean('is_default').notNullable().defaultTo(false)
      table.boolean('is_visible').notNullable().defaultTo(true)
      table.integer('position').notNullable().defaultTo(0)
      // A secret address for subscribing to it from other apps (.ics), hashed.
      table.string('feed_token_hash', 64).nullable().index()
      // A subscribed calendar: its events come from this link and are read-only.
      table.string('source_url', 2000).nullable()
      table.dateTime('fetched_at').nullable()
      table.string('fetch_error', 300).nullable()
      table.dateTime('created_at').notNullable()
      table.dateTime('updated_at').notNullable()
      table.dateTime('deleted_at').nullable()
      table.index(['user_id', 'updated_at'])
    })

    this.schema.createTable('calendar_events', (table) => {
      table.string('id', 36).primary()
      // The calendar's owner, whoever added the event.
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('calendar_id', 36).notNullable().references('calendars.id').onDelete('CASCADE')

      table.string('title', 200).notNullable()
      table.text('description').nullable()
      table.string('location', 300).nullable()
      // Overrides the calendar's color when set.
      table.string('color', 7).nullable()
      // A video call or web page for the event.
      table.string('url', 2000).nullable()
      // Busy (the default) or free, as other calendars show availability.
      table.boolean('busy').notNullable().defaultTo(true)

      // Timed events: moments. All-day events: UTC midnight of the first day
      // and of the day after the last (they keep their dates everywhere).
      table.boolean('all_day').notNullable().defaultTo(false)
      table.dateTime('starts_at').notNullable()
      table.dateTime('ends_at').notNullable()
      table.string('time_zone', 64).notNullable().defaultTo('UTC')

      // Repeats: an RRULE body (see shared/calendar/recurrence.ts), skipped
      // occurrences, and when the series ends (null: never) for range queries.
      table.string('rrule', 500).nullable()
      table.text('exdates').notNullable()
      table.dateTime('series_ends_at').nullable()
      // An occurrence edited on its own: the series it came from and where
      // that occurrence was.
      table.string('recurring_event_id', 36).nullable()
      table.dateTime('original_starts_at').nullable()

      // Minutes before the start, e.g. [10, 1440].
      table.text('reminders').notNullable()
      // The UID from the .ics link, for events in a subscribed calendar.
      table.string('uid', 500).nullable()

      table.dateTime('created_at').notNullable()
      table.dateTime('updated_at').notNullable()
      table.dateTime('deleted_at').nullable()
      table.index(['calendar_id', 'updated_at'])
      table.index(['calendar_id', 'starts_at'])
    })

    // Calendars shared with other people, by email address.
    this.schema.createTable('calendar_shares', (table) => {
      table.increments('id')
      table.string('calendar_id', 36).notNullable().references('calendars.id').onDelete('CASCADE')
      table.string('email', 254).notNullable().index()
      // Whoever said yes to it, and when. Until then it's an invitation.
      table.integer('user_id').unsigned().nullable().references('users.id').onDelete('CASCADE')
      table.dateTime('accepted_at').nullable()
      // view: see the events; edit: also add, change and delete them.
      table.string('role', 8).notNullable()
      // The other person's own settings for it.
      table.boolean('is_visible').notNullable().defaultTo(true)
      table.string('color', 7).nullable()
      table.dateTime('created_at').notNullable()
      table.dateTime('updated_at').notNullable()
      table.unique(['calendar_id', 'email'])
      table.index(['user_id'])
    })

    // Each person's own alarms, for a calendar, an event or one occurrence.
    this.schema.createTable('calendar_alarm_settings', (table) => {
      table.string('id', 36).primary()
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('calendar_id', 36).notNullable().references('calendars.id').onDelete('CASCADE')
      // No event: the calendar's defaults. An event (the series, for a
      // repeating one) without occurrence_start: every occurrence of it.
      // Both: one occurrence, by the time it was first scheduled for.
      table.string('event_id', 36).nullable()
      table.string('occurrence_start', 40).nullable()
      table.text('settings').notNullable()
      table.dateTime('created_at').notNullable()
      table.dateTime('updated_at').notNullable()
      table.dateTime('deleted_at').nullable()
      table.index(['user_id', 'updated_at'])
    })
  }

  async down() {
    for (const table of [
      'calendar_alarm_settings',
      'calendar_shares',
      'calendar_events',
      'calendars',
      'calendar_settings',
    ]) {
      this.schema.dropTable(table)
    }
  }
}
