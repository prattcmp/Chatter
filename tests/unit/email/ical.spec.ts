import { test } from '@japa/runner'
import { inviteReply, parseInvite } from '#services/mail/ical'

function calendar(...lines: string[]) {
  return [
    'BEGIN:VCALENDAR',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    ...lines,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
}

test.group('Reading calendar invites', () => {
  test('times written in UTC, a named zone or an Outlook zone name', ({ assert }) => {
    assert.equal(
      parseInvite(calendar('UID:a', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z'))!.start,
      '2027-01-05T15:00:00.000Z'
    )
    assert.equal(
      parseInvite(calendar('UID:b', 'DTSTART;TZID=Europe/Paris:20270705T090000'))!.start,
      '2027-07-05T09:00:00.000+02:00'
    )
    assert.equal(
      parseInvite(calendar('UID:c', 'DTSTART;TZID="Pacific Standard Time":20270105T090000'))!.start,
      '2027-01-05T09:00:00.000-08:00'
    )
  })

  test('all-day events, lengths and long lines folded onto the next', ({ assert }) => {
    const allDay = parseInvite(calendar('UID:d', 'DTSTART;VALUE=DATE:20270310'))!
    assert.isTrue(allDay.allDay)
    assert.isTrue(allDay.start!.startsWith('2027-03-10'))

    const timed = parseInvite(
      calendar(
        'UID:e',
        'DTSTART:20270105T150000Z',
        'DURATION:PT1H30M',
        'SUMMARY:A very long meeting title that',
        '  goes on\\; and on',
        'DESCRIPTION:Line one\\nLine two'
      )
    )!
    assert.equal(timed.end, '2027-01-05T16:30:00.000Z')
    assert.equal(timed.summary, 'A very long meeting title that goes on; and on')
    assert.equal(timed.description, 'Line one\nLine two')
  })

  test('a calendar with no event is no invite', ({ assert }) => {
    assert.isNull(parseInvite('BEGIN:VCALENDAR\r\nEND:VCALENDAR'))
    assert.isNull(parseInvite('not a calendar'))
  })

  test('the reply names the guest, their answer and the same event', ({ assert }) => {
    const invite = parseInvite(
      calendar(
        'UID:f@x',
        'SEQUENCE:3',
        'DTSTART:20270105T150000Z',
        'SUMMARY:Sync',
        'ORGANIZER;CN=Pat:mailto:pat@x.example'
      )
    )!
    const reply = inviteReply(
      invite,
      { name: 'Ada', address: 'ada@example.com' },
      'declined'
    ).replace(/\r\n[ \t]/g, '')
    assert.include(reply, 'METHOD:REPLY')
    assert.include(reply, 'UID:f@x')
    assert.include(reply, 'SEQUENCE:3')
    assert.include(reply, 'ATTENDEE;PARTSTAT=DECLINED;CN="Ada":mailto:ada@example.com')
    assert.include(reply, 'ORGANIZER;CN="Pat":mailto:pat@x.example')
  })
})
