import { test } from '@japa/runner'
import { checkPreview, firstLink, linkify, MAX_PREVIEW_THUMB } from '#shared/chat/links'
import { plainName } from '#shared/chat/client'

const links = (body: string) =>
  linkify(body).flatMap((part) => ('href' in part ? [[part.text, part.href]] : []))

/** A JPEG's first bytes, in base64. */
const jpeg = (length: number) => `/9j/${'A'.repeat(length - 4)}`

test.group('Links in messages', () => {
  test('finds links with a scheme, with www., and bare names, keeping the rest in order', ({
    assert,
  }) => {
    assert.deepEqual(links('see https://example.com/a?b=1#c and www.example.org or chatter.dev'), [
      ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
      ['www.example.org', 'https://www.example.org/'],
      ['chatter.dev', 'https://chatter.dev/'],
    ])
    assert.deepEqual(linkify('a https://x.io b'), [
      { text: 'a ' },
      { text: 'https://x.io', href: 'https://x.io/' },
      { text: ' b' },
    ])
    assert.deepEqual(linkify('no links here'), [{ text: 'no links here' }])
    // The first link, as written.
    assert.equal(firstLink('hi www.a.com and https://b.com'), 'www.a.com')
    assert.isNull(firstLink('nothing'))
  })

  test('links only what is plainly shown: {0}')
    .with([
      // Punctuation and unopened brackets stay out of the link.
      [
        'Go to https://example.com/page.',
        [['https://example.com/page', 'https://example.com/page']],
      ],
      ['(see https://example.com/x)!', [['https://example.com/x', 'https://example.com/x']]],
      [
        'https://en.wikipedia.org/wiki/Foo_(bar)',
        [['https://en.wikipedia.org/wiki/Foo_(bar)', 'https://en.wikipedia.org/wiki/Foo_(bar)']],
      ],
      // Invisible formatting ends a link: a right-to-left override would make
      // "gpj.exe" read as "exe.jpg".
      ['https://evil.example/\u202Egpj.exe', [['https://evil.example/', 'https://evil.example/']]],
      ['https://exa\u200Bmple.com', [['mple.com', 'https://mple.com/']]],
      // A host in another script is shown the way the browser opens it.
      [
        'https://аpple.com/login',
        [['https://xn--pple-43d.com/login', 'https://xn--pple-43d.com/login']],
      ],
      // Never other schemes, e-mail addresses, files, versions or credentials.
      ['javascript:alert(1) ada@example.com notes.txt v1.2.3 data:text/html,hi', []],
      ['https://user:pw@example.com', []],
    ] as [string, string[][]][])
    .run(({ assert }, [body, expected]) => assert.deepEqual(links(body), expected))
})

test.group('Link previews', () => {
  test('are kept only for a link the message shows, cleaned, with small JPEGs only', ({
    assert,
  }) => {
    const body = 'look at https://example.com/a'
    assert.deepEqual(checkPreview({ url: 'https://example.com/a', title: 'A' }, body), {
      url: 'https://example.com/a',
      title: 'A',
    })
    assert.isNull(checkPreview({ url: 'https://evil.example/a', title: 'A' }, body))
    assert.isNull(checkPreview({ url: 'https://example.com/a', title: '' }, body))
    assert.isNull(checkPreview('nope', body))

    const url = 'https://x.io'
    const preview = checkPreview({ url, title: ' A‮\n  title ', thumb: 'PHN2Zz4=', extra: 1 }, url)
    assert.deepEqual(preview, { url, title: 'A title' })
    assert.equal(checkPreview({ url, title: 'T', thumb: jpeg(100) }, url)?.thumb, jpeg(100))
    const big = checkPreview({ url, title: 'T', thumb: jpeg(MAX_PREVIEW_THUMB + 4) }, url)
    assert.notProperty(big, 'thumb')
  })
})

test.group('Names shown in a chat', () => {
  test('drop invisible formatting characters and extra spaces', ({ assert }) => {
    assert.equal(plainName('  Ada‮   Love​lace '), 'Ada Lovelace')
  })
})
