import { test } from '@japa/runner'
import type { Fetch } from '#shared/mail/device/provider_api'
import {
  answers,
  finishWebsiteSignIn,
  freshWebsiteLogin,
  startWebsiteSignIn,
} from '#shared/mail/device/website_sign_in'
import { ProviderMailbox } from '#tests/provider_services'

const HOME = 'https://chatter.example/mail-signed-in.html'
const answerWith = (fields: Record<string, string>) => new URLSearchParams(fields).toString()

/** Microsoft's token service. */
function microsoft(reply: (form: URLSearchParams) => { status?: number; body: object }) {
  const asked: URLSearchParams[] = []
  const fetcher: Fetch = async (url, { body }) => {
    if (url !== 'https://login.microsoftonline.com/common/oauth2/v2.0/token') throw new Error(url)
    const form = new URLSearchParams(String(body))
    asked.push(form)
    const { status = 200, body: said } = reply(form)
    return { status, json: async () => said, arrayBuffer: async () => new ArrayBuffer(0) }
  }
  return { fetcher, asked }
}
const idToken = (claims: object) =>
  `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`

test.group('Signing in to a mailbox on the website', () => {
  test('Google: a token for the page alone, after the "#"', async ({ assert }) => {
    const start = startWebsiteSignIn('google', 'web-id', HOME, { address: 'ada@example.com' })
    const { origin, pathname, searchParams: asked } = new URL(start.url)
    assert.equal(origin + pathname, 'https://accounts.google.com/o/oauth2/v2/auth')
    assert.equal(asked.get('response_type'), 'token')
    assert.equal(asked.get('redirect_uri'), HOME)
    assert.equal(asked.get('scope'), 'https://mail.google.com/')
    assert.equal(asked.get('login_hint'), 'ada@example.com')

    const said = {
      state: start.state,
      access_token: 'good-token',
      expires_in: '3600',
      scope: 'https://mail.google.com/',
    }
    const { gmail } = new ProviderMailbox()
    const finish = (answer: object, vacation = false) => {
      const text = answerWith(answer as Record<string, string>)
      return finishWebsiteSignIn(gmail, 'google', 'web-id', HOME, start, text, vacation)
    }
    const login = await finish(said, true)
    assert.deepInclude(login!, {
      address: 'ada@example.com',
      token: 'good-token',
      refreshToken: null,
      vacation: false,
    })
    assert.isAbove(login!.until, Date.now() + 50 * 60_000)
    assert.isFalse(answers(start, answerWith({ ...said, state: 'another' })))
    await assert.rejects(() => finish({ ...said, state: 'another' }), /wasn’t started here/)
    await assert.rejects(() => finish({ ...said, scope: 'openid' }), /read your mail/)
    assert.isNull(await finish({ state: start.state, error: 'access_denied' }))
    // No way to go on without the window.
    const ended = { ...login!, until: 0 }
    await assert.rejects(() => freshWebsiteLogin(gmail, 'web-id', ended), /signed-out/)
  })

  test('Microsoft: a code the page trades itself, and later tokens without the window', async ({
    assert,
  }) => {
    const start = startWebsiteSignIn('microsoft', 'web-id', HOME, { vacation: true })
    const asked = new URL(start.url).searchParams
    assert.equal(asked.get('response_mode'), 'fragment')
    assert.equal(asked.get('code_challenge_method'), 'S256')
    assert.include(asked.get('scope')!, 'https://graph.microsoft.com/MailboxSettings.ReadWrite')
    assert.notInclude(asked.get('scope')!, 'IMAP')

    let round = 0
    const service = microsoft(() => ({
      body: {
        access_token: `token-${++round}`,
        refresh_token: `refresh-${round}`,
        expires_in: 3600,
        id_token: idToken({ preferred_username: 'Ada@Example.com' }),
      },
    }))
    const text = answerWith({ state: start.state, code: 'the-code' })
    const { fetcher } = service
    const login = await finishWebsiteSignIn(fetcher, 'microsoft', 'web-id', HOME, start, text, true)
    assert.deepInclude(login!, { address: 'ada@example.com', token: 'token-1', vacation: true })
    assert.equal(service.asked[0].get('code_verifier'), start.verifier)
    assert.isNull(service.asked[0].get('client_secret'))

    assert.equal(await freshWebsiteLogin(fetcher, 'web-id', login!), login!)
    const next = await freshWebsiteLogin(fetcher, 'web-id', { ...login!, until: 0 })
    assert.deepInclude(next, { token: 'token-2', refreshToken: 'refresh-2' })
    const over = microsoft(() => ({ status: 400, body: { error: 'invalid_grant' } }))
    await assert.rejects(
      () => freshWebsiteLogin(over.fetcher, 'web-id', { ...login!, until: 0 }),
      /signed-out/
    )
  })
})
