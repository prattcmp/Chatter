import { test } from '@japa/runner'
import { canUnsubscribe, parseListUnsubscribe } from '#shared/mail/unsubscribe'
import { remoteImageUrls, sanitizeMessageHtml } from '#services/mail/message_html'

test.group('List-Unsubscribe', () => {
  test('finds the web page and the email, and ignores what it can’t use', ({ assert }) => {
    const options = parseListUnsubscribe(
      '<https://list.example/u?id=1>, <mailto:Leave@List.example?subject=Remove%20me&body=bye>'
    )
    assert.equal(options.web, 'https://list.example/u?id=1')
    assert.deepEqual(options.email, {
      address: 'leave@list.example',
      subject: 'Remove me',
      body: 'bye',
    })

    // Ignores what it can’t use.
    assert.deepEqual(parseListUnsubscribe('<http://plain.example/u>, <javascript:alert(1)>'), {
      web: null,
      email: null,
    })
    assert.isFalse(canUnsubscribe(null))
    assert.isFalse(canUnsubscribe('<mailto:not-an-address>'))
    assert.isTrue(canUnsubscribe('<mailto:a@b.example>'))
  })
})

test.group('Pictures from elsewhere in HTML mail', () => {
  test('are listed, and shown only when fetched', ({ assert }) => {
    const html =
      '<img src="https://a.example/1.png"><img src="https://a.example/1.png"><img src="http://b.example/2.gif">'
    assert.deepEqual(remoteImageUrls(html), ['https://a.example/1.png', 'http://b.example/2.gif'])

    const blocked = sanitizeMessageHtml(html, () => null)
    assert.equal(blocked.blockedImages, 3)
    assert.notInclude(blocked.html, 'a.example')

    const shown = sanitizeMessageHtml(
      html,
      () => null,
      (url) => (url.startsWith('https://a.example') ? 'data:image/png;base64,AAAA' : null)
    )
    assert.equal(shown.blockedImages, 1)
    assert.include(shown.html, 'src="data:image/png;base64,AAAA"')
    assert.notInclude(shown.html, 'b.example')
  })
})
