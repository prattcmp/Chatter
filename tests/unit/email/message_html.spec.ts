import { test } from '@japa/runner'
import {
  composedHtmlToText,
  htmlToText,
  sanitizeMessageHtml,
  snippetOf,
  textToHtml,
} from '#services/mail/message_html'

const none = () => null

test.group('Cleaning HTML mail', () => {
  test('keeps only safe HTML: no scripts, remote loads or referrers, but styles and cid pictures', ({
    assert,
  }) => {
    const { html } = sanitizeMessageHtml(
      '<p onclick="steal()">Hi<script>alert(1)</script></p><iframe src="https://x"></iframe><form action="https://x"><input></form><a href="javascript:alert(1)">x</a>',
      none
    )
    assert.notInclude(html, 'script')
    assert.notInclude(html, 'onclick')
    assert.notInclude(html, 'iframe')
    assert.notInclude(html, 'form')
    assert.notInclude(html, 'javascript:')
    assert.include(html, '<p>Hi</p>')

    // Blocks remote images and counts them.
    const { html: secondHtml, blockedImages } = sanitizeMessageHtml(
      '<img src="https://tracker.example/p.gif"><img src="http://x/y.png" alt="logo">',
      none
    )
    assert.equal(blockedImages, 2)
    assert.notInclude(secondHtml, 'tracker')

    // Keeps inline styles but not ones that load something.
    const { html: thirdHtml } = sanitizeMessageHtml(
      '<div style="color: red; background: url(https://x/a.png)">x</div>',
      none
    )
    assert.include(thirdHtml, 'color:red')
    assert.notInclude(thirdHtml, 'url(')

    // Links open elsewhere, without telling the site where from.
    const { html: fourthHtml } = sanitizeMessageHtml('<a href="https://example.com">x</a>', none)
    assert.include(fourthHtml, 'target="_blank"')
    assert.include(fourthHtml, 'rel="noopener noreferrer"')

    // Pictures sent with the message are swapped in.
    const { html: fifthHtml, blockedImages: secondBlockedImages } = sanitizeMessageHtml(
      '<img src="cid:logo@x">',
      (cid) => (cid === 'logo@x' ? 'data:image/png;base64,AAAA' : null)
    )
    assert.equal(secondBlockedImages, 0)
    assert.include(fifthHtml, 'src="data:image/png;base64,AAAA"')
  })

  test('text and previews', ({ assert }) => {
    assert.equal(htmlToText('<p>One &amp; two</p><p>Three</p>'), 'One & two\nThree')
    assert.include(textToHtml('a <b>\n> quoted'), 'a &lt;b&gt;')
    assert.include(textToHtml('a\n> quoted'), '<blockquote')
    assert.include(
      textToHtml('see https://example.com/a?b=1&c=2 now'),
      '<a href="https://example.com/a?b=1&amp;c=2">https://example.com/a?b=1&amp;c=2</a> now'
    )
    assert.equal(snippetOf('Hello\n\n> old\nthere'), 'Hello there')
  })
})

test.group('The text of a message written here', () => {
  test('each line typed stays on its own line', ({ assert }) => {
    assert.equal(
      composedHtmlToText('Written beside the list.<div>https://example.com</div><div>Ada</div>'),
      'Written beside the list.\nhttps://example.com\nAda'
    )
    assert.equal(composedHtmlToText('<div>One</div><div>Two</div>'), 'One\nTwo')
    assert.equal(composedHtmlToText('<b>Bold</b><div>Next</div>'), 'Bold\nNext')
  })
})
