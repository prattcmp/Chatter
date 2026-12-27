import { test } from '@japa/runner'
import { messageTerms, parseQuery, words } from '#shared/mail/search_terms'

const message = {
  folder: 'inbox',
  from: { name: 'Ada Lovelace', address: 'ada@example.com' },
  to: [{ name: 'Grace', address: 'grace@navy.example' }],
  cc: [],
  bcc: [{ name: '', address: 'hidden@example.org' }],
  subject: 'Re: Café invoice for March',
  text: 'The engine is ready. 東京都に行きます.',
  isRead: false,
  isStarred: true,
  hasAttachments: true,
}

test.group('Search terms', () => {
  test('words are folded to lower case without accents; text without spaces is paired', ({
    assert,
  }) => {
    assert.deepEqual(words('Café, NAÏVE résumé!'), ['cafe', 'naive', 'resume'])

    // Text written without spaces is split into pairs of characters.
    assert.deepEqual(words('東京都'), ['東京', '京都'])
    assert.deepEqual(words('mail送信'), ['mail', '送信'])
    assert.deepEqual(words('東'), ['東'])
  })

  test('a message is found by its words, where they are and its state', ({ assert }) => {
    const terms = messageTerms(message)
    for (const term of [
      'ada',
      'lovelace',
      'example',
      'grace',
      'hidden',
      'invoice',
      'cafe',
      'engine',
      '東京',
      'from:ada',
      'from:lovelace',
      'to:grace',
      'to:hidden',
      'subject:invoice',
      'in:inbox',
      'is:unread',
      'is:starred',
      'has:attachment',
    ]) {
      assert.include(terms, term)
    }
    assert.notInclude(terms, 'from:grace')
    assert.notInclude(terms, 'is:read')
    assert.equal(new Set(terms).size, terms.length)
  })

  test('queries read words, fields, quotes, states and exclusions', ({ assert }) => {
    assert.deepEqual(parseQuery('Invoice  march'), {
      include: [
        { term: 'invoice', exact: false },
        { term: 'march', exact: false },
      ],
      exclude: [],
    })
    assert.deepEqual(parseQuery('from:ada@example.com subject:"march invoice"').include, [
      { term: 'from:ada', exact: false },
      { term: 'from:example', exact: false },
      { term: 'from:com', exact: false },
      { term: 'subject:march', exact: false },
      { term: 'subject:invoice', exact: false },
    ])
    assert.deepEqual(parseQuery('is:unread has:files -newsletter'), {
      include: [
        { term: 'is:unread', exact: true },
        { term: 'has:attachment', exact: true },
      ],
      exclude: [{ term: 'newsletter', exact: false }],
    })
    // One letter must be a whole word; unknown "word:" is just words.
    assert.deepEqual(parseQuery('a re:lunch').include, [
      { term: 'a', exact: true },
      { term: 're', exact: false },
      { term: 'lunch', exact: false },
    ])
    assert.deepEqual(parseQuery('  ').include, [])
  })
})
