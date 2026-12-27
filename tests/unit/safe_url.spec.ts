import { test } from '@japa/runner'
import { hasHiddenCharacters, imageDataUrl, safeAppPath, safeHref } from '#shared/safe_url'
import { checkPreview, linkHref, linkify } from '#shared/chat/links'

test.group('Safe link addresses', () => {
  test('keeps whole http(s) addresses, and refuses what is not text, in previews too', ({
    assert,
  }) => {
    assert.equal(safeHref('https://example.com'), 'https://example.com/')
    assert.equal(safeHref('http://example.com/a?b=1#c'), 'http://example.com/a?b=1#c')
    // The scheme is read the way the browser reads it.
    assert.equal(safeHref('HTTPS://Example.com/x'), 'https://example.com/x')

    // Refuses things that are not text.
    const values = [null, undefined, 1, {}, ['https://example.com'], new URL('https://x.io')]
    for (const value of values) assert.isUndefined(safeHref(value))

    // A preview can't carry an unsafe link.
    assert.isNull(checkPreview({ url: 'javascript:alert(1)', title: 'Hi' }, 'javascript:alert(1)'))
  })

  test('refuses {0}')
    .with([
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'java\rscript:alert(1)',
      '\u0000javascript:alert(1)',
      '\u200bjavascript:alert(1)',
      'javascript%3Aalert(1)',
      '&#106;avascript:alert(1)',
      'jav&#x09;ascript:alert(1)',
      'vbscript:msgbox(1)',
      'VBScript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'DATA:text/html,x',
      'file:///etc/passwd',
      'blob:https://example.com/1234',
      'ftp://example.com',
      '//example.com',
      '/chats',
      'example.com',
      'https://user:pass@example.com',
      'https://user@example.com',
      'https://exa mple.com',
      'https://example.com/\u202egnp.exe',
      'https:',
      '',
    ])
    .run(({ assert }, value) => {
      assert.isUndefined(safeHref(value))
    })

  test('message links never come out with another scheme', ({ assert }) => {
    for (const body of [
      'javascript:alert(1)',
      'click javascript:alert(document.cookie)//example.com',
      'JAVASCRIPT:alert(1)//x.com',
      'data:text/html,<script>alert(1)</script>.com',
      'vbscript:msgbox(1)//example.com',
      'https://example.com\u0001/x',
    ]) {
      for (const part of linkify(body)) {
        if ('href' in part) assert.match(part.href, /^https?:\/\/[^\s]+$/)
      }
    }
    assert.isNull(linkHref('javascript:alert(1)'))
    assert.isNull(linkHref('data:text/html,x'))
    // A control character makes it plain text rather than a link.
    assert.isNull(linkHref('https://example.com/\u0001'))
  })
})

test.group('Safe paths to go to next', () => {
  test('keeps paths on this site, and spots characters a browser would drop', ({ assert }) => {
    assert.equal(safeAppPath('/chats'), '/chats')
    assert.equal(safeAppPath('/settings/security?x=1#y'), '/settings/security?x=1#y')

    // Spots characters a browser would drop.
    assert.isTrue(hasHiddenCharacters('/\t/example.com'))
    assert.isTrue(hasHiddenCharacters('https://a.com/\u2066'))
    assert.isFalse(hasHiddenCharacters('https://a.com/b?c=d'))
  })

  test('refuses {0}')
    .with([
      '//example.com',
      '/\\example.com',
      '/\t/example.com',
      '/\n/example.com',
      '/\r/example.com',
      ' //example.com',
      '/\u200b/example.com',
      'https://example.com',
      'javascript:alert(1)',
      'chats',
      '',
    ])
    .run(({ assert }, value) => {
      assert.isNull(safeAppPath(value))
    })
})

test.group('Picture addresses', () => {
  test('makes data: addresses for plain pictures only', ({ assert }) => {
    assert.equal(imageDataUrl('image/jpeg', '/9j/AA=='), 'data:image/jpeg;base64,/9j/AA==')
    // URL-safe base64, as photos travel, is turned back into standard base64.
    assert.equal(imageDataUrl('image/png', 'ab-_'), 'data:image/png;base64,ab+/')
    assert.equal(imageDataUrl('image/webp', 'UklG'), 'data:image/webp;base64,UklG')
  })

  test('refuses type {0}')
    .with([
      'image/svg+xml',
      'text/html',
      'image/jpeg;charset=utf-8',
      'IMAGE/JPEG',
      '',
      'text/html,',
    ])
    .run(({ assert }, mime) => {
      assert.isUndefined(imageDataUrl(mime, 'AAAA'))
    })

  test('refuses data {0}')
    .with(['', 'AA AA', 'AA;base64', 'AA,<script>', 'AA"onerror="x', 'AA===', '\u0000'])
    .run(({ assert }, data) => {
      assert.isUndefined(imageDataUrl('image/jpeg', data))
    })
})
