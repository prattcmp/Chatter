import { test } from '@japa/runner'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { PrivateDevice, accessTo, secretMail, smtpWithTrouble } from '#tests/private_mail'

const INVITE = [
  ...['BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:REQUEST', 'BEGIN:VEVENT', 'UID:lunch@example.org'],
  ...['DTSTAMP:20261201T100000Z', 'DTSTART:20270105T120000Z', 'DTEND:20270105T130000Z'],
  ...['SUMMARY:Lunch', 'ORGANIZER;CN=Grace:mailto:grace@example.org'],
  ...['ATTENDEE;CN=Ada:mailto:ada@example.com', 'END:VEVENT', 'END:VCALENDAR'],
]

const mail = (headers: string[], body = 'hello') =>
  [
    ...['From: Grace <grace@example.org>', 'To: ada@example.com'],
    ...[`Date: ${new Date().toUTCString()}`, ...headers, '', body],
  ].join('\r\n')

/** What the server does for other mail, done here for mail it can't read. */
test.group('The Email tab, with Private mail', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  async function ada(
    cleanup: (work: () => void | Promise<void>) => void,
    messages: string[],
    set: (device: PrivateDevice) => void = () => undefined
  ) {
    const imap = await startImapServer(
      messages.map((raw) => ({ raw })),
      { Sent: { specialUse: '\\Sent' }, Trash: { specialUse: '\\Trash' }, Junk: {} },
      { tls: true }
    )
    cleanup(() => imap.close())
    const smtp = await smtpWithTrouble()
    cleanup(() => smtp.close())
    const device = await PrivateDevice.open()
    const box = device.settings.addMailbox('ada@example.com', 'imap')
    set(device)
    const turn = async () => {
      const outcome = await device.turn(box, accessTo(imap, smtp), { older: true })
      if (outcome.problem) throw new Error(outcome.problem)
      return outcome
    }
    await turn()
    return { imap, smtp, device, box, turn, tab: device.mail }
  }

  test('lists, filters, counts and conversations', async ({ assert, cleanup }) => {
    const { device, box, tab } = await ada(cleanup, [
      secretMail(),
      rawMessage(1),
      mail([
        'Subject: Re: Quarterly secret',
        'Message-ID: <r1@example.org>',
        'In-Reply-To: <secret-id-1@example.org>',
      ]),
    ])
    const list = (options: object) => tab.list({ folder: 'inbox', ...options }).messages
    assert.lengthOf(list({}), 3)
    assert.deepEqual(
      list({ filter: 'attachments' }).map(({ subject }) => subject),
      ['Quarterly secret']
    )
    assert.lengthOf(list({ q: 'grace' }), 2)
    assert.lengthOf(list({ account: box }), 3)
    assert.lengthOf(list({ account: box + 1 }), 0)

    const { id } = device.find('Quarterly secret')
    const seen = await tab.show(id)
    assert.isTrue(seen.isRead)
    assert.deepEqual(
      seen.thread
        .map((one: { id: number }) => one.id)
        .includes(device.find('Re: Quarterly secret').id),
      true
    )
    assert.deepInclude(tab.folders().folders.inbox, { total: 3, unread: 2 })
    await tab.update(id, { isStarred: true })
    assert.lengthOf(list({ filter: 'starred' }), 1)
    assert.lengthOf(list({ filter: 'unread' }), 2)
    assert.deepEqual(tab.markAllRead('inbox'), { changed: 2 })
    assert.deepEqual(
      tab.contacts('gra').map(({ address }) => address),
      ['grace@example.org']
    )

    // Muted, the whole conversation leaves.
    tab.mute(id, true)
    assert.deepEqual(device.subjects('inbox'), ['Outside message 1'])

    // Left out of the unified Inbox, it has one of its own.
    device.settings.changeMailbox(box, { inUnifiedInbox: false })
    assert.lengthOf(list({}), 0)
    assert.lengthOf(list({ account: box }), 1)
    assert.equal(tab.folders().folders.inbox.total, 0)
    assert.equal(tab.folders().mailboxes[box].total, 1)
  })

  test('labels, many at once, Trash and back, snoozing', async ({ assert, cleanup }) => {
    const { device, tab, imap, turn } = await ada(cleanup, [1, 2, 3].map(rawMessage))
    const id = (n: number) => device.find(`Outside message ${n}`).id
    const label = device.settings.addLabel({ name: 'Bills', color: 'red' })
    assert.throws(() => device.settings.addLabel({ name: 'bills', color: 'red' }), /already have/)
    await tab.bulk([id(1), id(2)], 'label', { labelId: label.id })
    assert.equal(device.settings.labels()[0].total, 2)
    assert.lengthOf(tab.list({ folder: 'all', label: label.id }).messages, 2)
    device.settings.removeLabel(label.id)
    assert.deepEqual(device.find('Outside message 1').labelIds, [])

    await tab.bulk([id(1), id(2)], 'delete')
    assert.deepEqual(device.subjects('inbox'), ['Outside message 3'])
    tab.restore(id(1))
    assert.lengthOf(device.subjects('inbox'), 2)
    assert.deepEqual(tab.emptyTrash(), { deleted: 1 })
    await turn()
    await turn()
    assert.lengthOf(imap.contents('INBOX'), 2)
    assert.lengthOf(imap.contents('Trash'), 0)

    assert.throws(() => tab.snooze(id(1), '2020-01-01T00:00:00Z'), /in the future/)
    const until = Date.now() + 3_600_000
    tab.snooze(id(1), new Date(until).toISOString())
    assert.deepEqual(device.subjects('snoozed'), ['Outside message 1'])
    assert.isFalse(tab.wakeDue())
    assert.isTrue(tab.wakeDue(until + 1000))
    assert.include(device.subjects('inbox'), 'Outside message 1')
    assert.isFalse(device.find('Outside message 1').isRead)
  })

  test('rules: tried first, run on demand, and on what’s new', async ({ assert, cleanup }) => {
    const { device, tab, imap, turn } = await ada(cleanup, [rawMessage(1), rawMessage(2)])
    const { settings } = device
    const folder = settings.addFolder('Garden')
    const form = {
      ...{ name: 'Ones', match: 'all' as const },
      conditions: [{ field: 'subject' as const, op: 'contains' as const, value: 'message 1' }],
      actions: [{ type: 'move' as const, folder: 'custom' as const, customFolderId: folder.id }],
    }
    const { checked, matches } = await settings.previewRule(form)
    assert.deepEqual([checked, matches.length], [2, 1])
    assert.lengthOf(device.subjects('inbox'), 2)
    const rule = settings.addRule(form)
    assert.deepEqual(await settings.runRule(rule.id), { checked: 2, changed: 1 })
    assert.equal(settings.folders()[0].total, 1)
    // A sender's blocked by a rule, too.
    imap.deliver(mail(['Subject: Outside message 12', 'Message-ID: <x12@example.org>']))
    await turn()
    assert.equal(settings.folders()[0].total, 2)
    assert.deepEqual(settings.removeFolder(folder.id), { moved: 2 })
    assert.lengthOf(device.subjects('archive'), 2)

    // Asking a model takes a computer that has one.
    const asks = {
      ...form,
      conditions: [{ field: 'ai' as const, question: 'Is it spam?', model: 'qwen3-0.6b' }],
    }
    const { error } = await settings.previewRule(asks)
    assert.match(error!, /desktop app/)

    const two = device.find('Outside message 2')
    tab.block(two.id, rule.id)
    assert.deepEqual(device.subjects('junk'), ['Outside message 2'])
  })

  test('an invite, a mailing list, and a message as a file', async ({ assert, cleanup }) => {
    const { device, box, smtp, tab, turn } = await ada(cleanup, [
      secretMail(),
      mail(
        [
          'Subject: Lunch?',
          'Message-ID: <i1@example.org>',
          'MIME-Version: 1.0',
          'Content-Type: text/calendar; charset=utf-8; method=REQUEST; name=invite.ics',
        ],
        INVITE.join('\r\n')
      ),
    ])
    const lunch = device.find('Lunch?')
    const seen = await tab.show(lunch.id)
    assert.equal(seen.invite!.summary, 'Lunch')
    await device.writing.rsvp(lunch.id, 'accepted')
    const secret = device.find('Quarterly secret')
    const left = await device.writing.unsubscribe(secret.id)
    assert.equal(left.to, 'leave@list.example')
    await turn()
    assert.lengthOf(smtp.taken, 2)
    const reply = smtp.taken.find((one) => one.includes('Accepted: Lunch'))!
    assert.match(Buffer.from(reply).toString(), /To: "?Grace"? <grace@example.org>/)
    assert.deepEqual(smtp.envelopes.flat().sort(), ['grace@example.org', 'leave@list.example'])
    // Chatter's own mail isn't among the person's.
    assert.deepEqual(device.subjects('sent'), [])
    const answered = await tab.show(lunch.id)
    assert.equal(answered.invite!.response, 'accepted')

    const eml = Buffer.from(await device.writing.eml(secret.id)).toString()
    assert.include(eml, 'Subject: Quarterly secret')
    assert.include(eml, 'map-of-the-garden.txt')
    assert.isAbove(box, 2 ** 52 - 1)
  })

  test('no more is kept than was asked for, and a mailbox can go', async ({ assert, cleanup }) => {
    const { device, box, turn, tab } = await ada(cleanup, [1, 2, 3, 4, 5].map(rawMessage), (one) =>
      one.settings.changeMailbox(one.settings.mailboxes()[0].id, { keepCount: 3 })
    )
    assert.equal(device.settings.mailboxes()[0].kept, 3)
    device.settings.changeMailbox(box, { keepCount: 2 })
    await turn()
    assert.equal(device.settings.mailboxes()[0].kept, 2)
    // Its messages stay, unless it goes elsewhere with them.
    device.settings.removeMailbox(box)
    assert.lengthOf(tab.list({ folder: 'inbox' }).messages, 2)
    assert.isNull(tab.list({ folder: 'inbox' }).messages[0].mailAccountId)
  })

  test('a search index is told what changed, and what’s gone', async ({ assert, cleanup }) => {
    const { device, tab } = await ada(cleanup, [secretMail(), rawMessage(1)])
    const first = await tab.changes(null)
    assert.isFalse(first.more)
    const secret = first.messages.find(({ subject }) => subject === 'Quarterly secret')!
    assert.include(secret.text, 'under the oak')
    const none = await tab.changes(first.cursor)
    assert.lengthOf(none.messages, 0)
    await tab.update(device.find('Outside message 1').id, { isRead: true })
    await device.sync()
    const next = await tab.changes(first.cursor)
    assert.lengthOf(next.messages, 1)
    await tab.remove(secret.id)
    await tab.remove(secret.id)
    const last = await tab.changes(next.cursor)
    assert.equal(last.count, 1)
    assert.notEqual(last.idSum, first.idSum)
    assert.deepEqual(tab.ids(), [device.find('Outside message 1').id])
  })
})
