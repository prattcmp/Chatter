import { test } from '@japa/runner'
import { downloadProblem, mailServerProblem } from '#services/mail/plain_errors'

const failure = (message: string, extra: object = {}) => Object.assign(new Error(message), extra)

test.group('Plain errors', () => {
  test('mail server problems say what to try or the server’s reason, without codes', ({
    assert,
  }) => {
    const cases: [Error, RegExp][] = [
      [failure('Command failed', { authenticationFailed: true }), /user name or password/],
      [
        failure('Invalid login: 535', { code: 'EAUTH', response: '535 no' }),
        /user name or password/,
      ],
      [
        failure('getaddrinfo ENOTFOUND imap.x', { code: 'ENOTFOUND' }),
        /no incoming server at that/,
      ],
      [failure('connect ECONNREFUSED 127.0.0.1:1', { code: 'ESOCKET' }), /isn't answering/],
      [
        failure('self-signed certificate', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }),
        /secure connection/,
      ],
      [failure('SSL routines:wrong version number', { code: 'ESOCKET' }), /secure connection/],
      [failure('Greeting never received', { code: 'ETIMEDOUT' }), /too long/],
      [failure('Connection not available', { code: 'NoConnection' }), /connection to the incoming/],
      // imapflow, when the connection goes while a command waits for its answer.
      [
        failure('Connection not available', { code: 'NoConnection', response: false }),
        /connection to the incoming server was lost/,
      ],
      [failure('Socket timeout', { code: 'ETIMEOUT' }), /too long/],
      [failure('something odd'), /had a problem/],
    ]
    for (const [error, expected] of cases) {
      const text = mailServerProblem(error, 'incoming')
      assert.match(text, expected)
      assert.notMatch(text, /E[A-Z]{4,}|127\.0\.0\.1|535/)
    }

    // A server's own reason is passed on, without its status numbers.
    const refused = failure('Message failed: 550 5.1.1 No such user', {
      code: 'EENVELOPE',
      response: '550 5.1.1 No such user',
    })
    assert.equal(mailServerProblem(refused, 'outgoing'), 'the outgoing server said: No such user')
  })

  test('Yahoo turning an app password down says to make a new one', ({ assert }) => {
    const refused = failure('Command failed', { authenticationFailed: true })
    const yahoo = { isYahoo: true, isOAuth: false }
    assert.match(mailServerProblem(refused, 'incoming', yahoo), /new app password at Yahoo/)
    assert.notMatch(
      mailServerProblem(refused, 'incoming', { isYahoo: true, isOAuth: true }),
      /at Yahoo/
    )
  })

  test('Gmail turning an app password down says to make a new one', ({ assert }) => {
    const refused = failure('Command failed', { authenticationFailed: true })
    const gmail = { isYahoo: false, isOAuth: false, imapHost: 'imap.gmail.com' }
    assert.match(mailServerProblem(refused, 'incoming', gmail), /make a new one at Google/)
    assert.notMatch(
      mailServerProblem(refused, 'incoming', { ...gmail, imapHost: 'mail.example.org' }),
      /Google/
    )
  })

  test('a model download that stops says why', ({ assert }) => {
    assert.match(downloadProblem(failure('write ENOSPC', { code: 'ENOSPC' })), /free space/)
    assert.match(downloadProblem(new TypeError('fetch failed')), /Check the connection/)
  })
})
