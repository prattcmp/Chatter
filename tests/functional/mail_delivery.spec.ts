import { test } from '@japa/runner'
import MagicLinkNotification from '#mails/magic_link_notification'
import ChatInviteNotification from '#mails/chat_invite_notification'
import { decodeQuotedPrintable, startSmtpServer } from '#tests/smtp'

/**
 * Magic-link and invite emails over a real SMTP connection to a local server: template
 * rendering, MIME encoding and the SMTP conversation all run for real.
 */
test.group('Mail delivery (local SMTP server)', (group) => {
  let smtp: Awaited<ReturnType<typeof startSmtpServer>>
  group.each.setup(async () => {
    smtp = await startSmtpServer()
    return () => smtp.close()
  })

  test('a magic-link email reaches the SMTP server with its link', async ({ assert }) => {
    const url = 'http://localhost:3334/auth/magic/example-token'
    await smtp.mailer.send(new MagicLinkNotification('ada@example.com', url, 'signup', '15m'))

    assert.lengthOf(smtp.received, 1)
    const [message] = smtp.received
    assert.deepEqual(message.to, ['ada@example.com'])
    assert.equal(message.from, 'no-reply@example.com')

    const body = decodeQuotedPrintable(message.raw)
    assert.match(body, /^Subject: .+/m)
    assert.include(body, 'Content-Type: text/html')
    // The link must survive encoding intact, or nobody can sign in.
    assert.include(body, `href="${url}"`)

    // Branded layout: the logo travels as an inline image, and there's a plain-text part.
    assert.include(body, 'src="cid:chatter-logo"')
    assert.include(body, 'alt="Chatter"')
    assert.match(body, /^Content-ID: <chatter-logo>/m)
    assert.include(body, 'Content-Type: text/plain')
  })

  test('an invite email carries a link and a one-click header to stop them', async ({ assert }) => {
    const stopUrl = 'http://localhost:3334/invites/stop/' + 'a'.repeat(64)
    const oneClickUrl = `${stopUrl}/one-click`
    await smtp.mailer.send(
      new ChatInviteNotification(
        'nobody@example.com',
        'Ada Lovelace',
        'http://localhost:3334/login?email=nobody%40example.com',
        { stopUrl, oneClickUrl }
      )
    )

    const [message] = smtp.received
    const body = decodeQuotedPrintable(message.raw)
    // Long headers are folded onto continuation lines; unfold them to read.
    const headers = message.raw.split('\r\n\r\n')[0].replace(/\r\n(?=[ \t])/g, '')
    // Mail apps show their own unsubscribe button from these (RFC 8058).
    assert.include(headers, `List-Unsubscribe: <${oneClickUrl}>`)
    assert.include(headers, 'List-Unsubscribe-Post: List-Unsubscribe=One-Click')
    // And the email itself links to the page, in both parts.
    assert.include(body, `href="${stopUrl}"`)
    assert.include(body, `Stop them: ${stopUrl}`)
  })
})
