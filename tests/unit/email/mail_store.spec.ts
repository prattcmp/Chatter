import { test } from '@japa/runner'
import Message from '#models/mail/message'
import { storeRawMessage } from '#services/mail/mail_store'
import { freshMail, person } from '#tests/email_helpers'

const RAW = [
  'From: "Bob Example" <Bob@Example.com>',
  'To: Ada <ada@example.com>, team: carol@example.com, dave@example.com;',
  'Reply-To: list@example.com',
  'Subject: =?UTF-8?Q?Caf=C3=A9_plans?=',
  'Message-ID: <abc123@example.com>',
  'In-Reply-To: <earlier@example.com>',
  'Date: Tue, 01 Dec 2026 10:00:00 +0000',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Meet at <b>noon</b>.</p>',
  '--b1',
  'Content-Type: text/plain; name="list.txt"',
  'Content-Disposition: attachment; filename="list.txt"',
  '',
  'eggs',
  '--b1--',
  '',
].join('\r\n')

test.group('Filing received mail', (group) => {
  freshMail(group)

  test('reads headers, HTML, groups and files', async ({ assert }) => {
    const user = await person('ada@example.com')
    const message = await storeRawMessage(user.id, RAW, {
      folder: 'inbox',
      source: 'imap',
      imapUid: 7,
    })
    assert.isNotNull(message)
    const stored = await Message.query()
      .where('id', message!.id)
      .preload('attachments')
      .firstOrFail()
    assert.equal(stored.subject, 'Café plans')
    assert.equal(stored.fromAddress, 'bob@example.com')
    assert.equal(stored.fromName, 'Bob Example')
    assert.deepEqual(
      stored.to.map((a) => a.address),
      ['ada@example.com', 'carol@example.com', 'dave@example.com']
    )
    assert.deepEqual(stored.replyTo, [{ name: '', address: 'list@example.com' }])
    assert.equal(stored.messageId, '<abc123@example.com>')
    assert.equal(stored.inReplyTo, '<earlier@example.com>')
    assert.equal(stored.textBody, 'Meet at noon.')
    assert.include(stored.htmlBody!, '<b>noon</b>')
    assert.equal(stored.imapUid, 7)
    assert.lengthOf(stored.attachments, 1)
    assert.equal(stored.attachments[0].filename, 'list.txt')
  })

  test('the same message is not filed twice', async ({ assert }) => {
    const user = await person('ada@example.com')
    await storeRawMessage(user.id, RAW, { folder: 'inbox', source: 'imap' })
    const again = await storeRawMessage(user.id, RAW, { folder: 'inbox', source: 'imap' })
    assert.isNull(again)
    assert.lengthOf(await Message.all(), 1)
  })
})
