import { test } from '@japa/runner'
import { pluck } from '#tests/api'
import { forwardSubject, quote, replyRecipients, replySubject } from '#shared/mail/compose'

const original = {
  subject: 'Plans',
  from: { name: 'Bob', address: 'bob@example.com' },
  to: [
    { name: 'Ada', address: 'ada@example.com' },
    { name: 'Carol', address: 'carol@example.com' },
  ],
  cc: [{ name: '', address: 'dave@example.com' }],
  replyTo: [],
  date: '2026-12-01T10:00:00Z',
  textBody: 'Line one\nLine two',
}

test.group('Replies and forwards', () => {
  test('one Re: and one Fwd:, and every line quoted', ({ assert }) => {
    assert.equal(replySubject('Plans'), 'Re: Plans')
    assert.equal(replySubject('RE: Plans'), 'RE: Plans')
    assert.equal(forwardSubject('Plans'), 'Fwd: Plans')
    assert.equal(forwardSubject('Fw: Plans'), 'Fw: Plans')

    // Quotes every line.
    const text = quote(original)
    assert.include(text, 'Bob <bob@example.com> wrote:')
    assert.include(text, '> Line one\n> Line two')
  })

  test('reply goes to the sender or Reply-To; reply all adds the rest but not me', ({ assert }) => {
    assert.deepEqual(replyRecipients(original, 'ada@example.com', false), {
      to: [original.from],
      cc: [],
    })
    const all = replyRecipients(original, 'ADA@example.com', true)
    assert.deepEqual(pluck(all.cc, 'address'), ['carol@example.com', 'dave@example.com'])

    // Reply-To wins over From.
    const list = { ...original, replyTo: [{ name: 'List', address: 'list@example.com' }] }
    assert.deepEqual(pluck(replyRecipients(list, 'ada@example.com', false).to, 'address'), [
      'list@example.com',
    ])
  })
})
