import { test } from '@japa/runner'
import {
  type LinkPreview,
  checkPreview,
  firstLink,
  linkify,
  MAX_PREVIEW_THUMB,
  previewQueue,
  settlePreview,
} from '#shared/chat/links'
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

test.group('Previews still loading when a text is sent', () => {
  const preview: LinkPreview = { url: 'https://x.io', title: 'X' }
  const later = <T>(value: T, ms: number) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))

  test('are waited for, but left out when there is none, it fails or takes too long', async ({
    assert,
  }) => {
    assert.deepEqual(await settlePreview(later(preview, 20), 500), preview)
    assert.deepEqual(await settlePreview(preview), preview)
    assert.isUndefined(await settlePreview(undefined))

    // Are left out when there is none, the fetch fails, or it takes too long.
    assert.isUndefined(await settlePreview(Promise.resolve(null)))
    assert.isUndefined(await settlePreview(Promise.reject(new Error('offline'))))
    const started = Date.now()
    assert.isUndefined(await settlePreview(later(preview, 1000), 30))
    assert.isBelow(Date.now() - started, 500)
  })

  test('hold back what was sent after them, in order, only until the wait is over', async ({
    assert,
  }) => {
    const inOrder = previewQueue(500)
    const sent: string[] = []
    const send = async (text: string, pending?: Promise<LinkPreview | null> | LinkPreview) => {
      const ready = await inOrder(pending)
      sent.push(ready ? `${text} (${ready.title})` : text)
    }
    await Promise.all([send('first', later(preview, 40)), send('second'), send('third', preview)])
    assert.deepEqual(sent, ['first (X)', 'second', 'third (X)'])

    // That never arrive hold back the next ones only until the wait is over.
    const secondInOrder = previewQueue(30)
    const started = Date.now()
    const [first, second] = await Promise.all([
      secondInOrder(new Promise<LinkPreview | null>(() => {})),
      secondInOrder(undefined),
    ])
    assert.isUndefined(first)
    assert.isUndefined(second)
    assert.isBelow(Date.now() - started, 500)
  })
})

test.group('Names shown in a chat', () => {
  test('drop invisible formatting characters and extra spaces', ({ assert }) => {
    assert.equal(plainName('  Ada‮   Love​lace '), 'Ada Lovelace')
  })
})
