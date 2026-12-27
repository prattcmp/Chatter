import { test } from '@japa/runner'
import { canUnsubscribe, parseListUnsubscribe } from '#shared/mail/unsubscribe'
import { isPrivateAddress } from '#services/public_net'
import { remoteImageUrls, sanitizeMessageHtml } from '#services/mail/message_html'

test.group('List-Unsubscribe', () => {
  test('finds the web page and the email', ({ assert }) => {
    const options = parseListUnsubscribe(
      '<https://list.example/u?id=1>, <mailto:Leave@List.example?subject=Remove%20me&body=bye>'
    )
    assert.equal(options.web, 'https://list.example/u?id=1')
    assert.deepEqual(options.email, {
      address: 'leave@list.example',
      subject: 'Remove me',
      body: 'bye',
    })
  })

  test('ignores what it can’t use', ({ assert }) => {
    assert.deepEqual(parseListUnsubscribe('<http://plain.example/u>, <javascript:alert(1)>'), {
      web: null,
      email: null,
    })
    assert.isFalse(canUnsubscribe(null))
    assert.isFalse(canUnsubscribe('<mailto:not-an-address>'))
    assert.isTrue(canUnsubscribe('<mailto:a@b.example>'))
  })
})

test.group('Addresses the server may fetch from', () => {
  test('private and local addresses are refused', ({ assert }) => {
    for (const address of [
      '127.0.0.1',
      '10.0.0.8',
      '172.20.1.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:10.0.0.1',
    ]) {
      assert.isTrue(isPrivateAddress(address), address)
    }
    for (const address of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) {
      assert.isFalse(isPrivateAddress(address), address)
    }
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
