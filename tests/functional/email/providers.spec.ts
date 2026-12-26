import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import ProtonAccountRow from '#models/mail/proton_account'
import { drainBackground } from '#services/mail/background'
import { imapTarget, smtpTarget } from '#services/mail/mail_connection'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import { freshMail, localUser } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { FakeProton } from '#tests/proton_fake'

/** What a browser asks for when it opens a page: the app would answer, were these not the server's. */
const BROWSER = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

test.group('Email tab: Proton Mail through the built-in bridge', (group) => {
  freshMail(group)
  group.each.teardown(() => ProtonBridgeService.stop())

  async function withProton(cleanup: (fn: () => void | Promise<void>) => void, options = {}) {
    const proton = await new FakeProton(options).start()
    cleanup(() => proton.stop())
    const restore = overrideConfig('email.proton', {
      ...ProtonBridgeService.config,
      enabled: true,
      imapPort: 0,
      smtpPort: 0,
      apiUrl: proton.url,
    })
    cleanup(restore)
    return proton
  }

  test('signs in step by step, syncs into the Email tab and sends through Proton', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const proton = await withProton(cleanup, { totp: '424242' })
    await proton.deliver({ subject: 'Welcome to Proton', body: 'Hi Ada', labels: ['0'] })

    const wrong = await client
      .post('/api/mail/proton/login')
      .json({ username: 'ada', password: 'nope' })
      .withCsrfToken()
    wrong.assertStatus(422)
    assert.include(wrong.body().error, 'Wrong Proton username or password')

    const first = await client
      .post('/api/mail/proton/login')
      .json({ username: 'ada', password: proton.password })
      .withCsrfToken()
    first.assertStatus(200)
    assert.equal(first.body().step, 'totp')
    const second = await client
      .post(`/api/mail/proton/login/${first.body().loginId}`)
      .json({ totp: '424242' })
      .withCsrfToken()
    second.assertStatus(200)
    assert.equal(second.body().step, 'done')
    const account = second.body().account
    assert.equal(account.provider, 'proton')
    assert.equal(account.emailAddress, 'ada@proton.me')
    assert.isTrue(account.canFetch)

    // No Proton password anywhere in the database.
    const row = await ProtonAccountRow.findByOrFail('userId', user.id)
    assert.notInclude(JSON.stringify(await ProtonAccountRow.query().pojo()), proton.password)
    await ProtonBridgeService.ready(row.id)

    const synced = await client.post(`/api/mail/accounts/${account.id}/sync`).withCsrfToken()
    synced.assertStatus(200)
    assert.equal(synced.body().fetched, 1)
    const inbox = await Message.query().where('userId', user.id).where('folder', 'inbox')
    assert.deepEqual(
      inbox.map((m) => m.subject),
      ['Welcome to Proton']
    )

    // Sending goes out through the bridge, and Proton keeps the Sent copy (no second one).
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const sent = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/send`)
      .json({ to: 'grace@proton.me', subject: 'Hello', body: 'From Chatter' })
      .withCsrfToken()
    sent.assertStatus(200)
    await drainBackground()
    assert.lengthOf(proton.sent, 1)
    assert.equal(proton.sent[0].to, 'grace@proton.me')
    assert.equal(proton.sent[0].type, 1)
    assert.include(proton.sent[0].body, 'From Chatter')
    assert.lengthOf(
      [...proton.messages.values()].filter((m) => m.ID.startsWith('imported-')),
      0
    )

    // The server, editing: names yes, servers no.
    const edited = await client
      .put(`/api/mail/accounts/${account.id}`)
      .json({ emailAddress: 'ada@proton.me', displayName: 'Ada L.', imapHost: 'evil.example' })
      .withCsrfToken()
    edited.assertStatus(200)
    const saved = await MailAccount.findOrFail(account.id)
    assert.equal(saved.displayName, 'Ada L.')
    assert.equal(saved.imapHost, '127.0.0.1')

    // Removing the account signs out at Proton and forgets the bridge account.
    const removed = await client.delete(`/api/mail/accounts/${account.id}`).withCsrfToken()
    removed.assertStatus(200)
    assert.isNull(await ProtonAccountRow.find(row.id))
  }).timeout(60_000)

  test('Proton turning the bridge away is said plainly', async ({ client, assert, cleanup }) => {
    await localUser({ account: false })
    await withProton(cleanup, { refuseAppVersion: 10004 })
    const response = await client
      .post('/api/mail/proton/login')
      .json({ username: 'ada', password: 'correct horse' })
      .withCsrfToken()
    response.assertStatus(422)
    assert.include(response.body().error, 'paid plans')
  }).timeout(30_000)

  test('Proton’s human check is a step: open its page, then continue', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const proton = await withProton(cleanup, { humanVerification: true })
    const first = await client
      .post('/api/mail/proton/login')
      .json({ username: 'ada', password: proton.password })
      .withCsrfToken()
    first.assertStatus(200)
    assert.equal(first.body().step, 'human-verification')
    assert.equal(
      first.body().verifyUrl,
      `https://verify.proton.me/?methods=captcha&token=${encodeURIComponent(proton.verificationToken!)}`
    )

    proton.solveHumanVerification()
    const second = await client
      .post(`/api/mail/proton/login/${first.body().loginId}`)
      .json({ humanVerified: true })
      .withCsrfToken()
    second.assertStatus(200)
    assert.equal(second.body().step, 'done')
    assert.isNull(second.body().verifyUrl)
    assert.equal(second.body().account.emailAddress, 'ada@proton.me')
  }).timeout(60_000)
})

test.group('Email tab: Gmail and Microsoft 365 by OAuth', (group) => {
  freshMail(group)

  /** A token endpoint like Google's, Microsoft's and Yahoo's, standing in for `provider`'s. */
  async function fakeTokens(
    cleanup: (fn: () => void | Promise<void>) => void,
    provider: 'google' | 'microsoft' | 'yahoo' = 'google'
  ) {
    const requests: URLSearchParams[] = []
    let refreshes = 0
    const idToken = (claims: object) =>
      `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`
    const server = http.createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const params = new URLSearchParams(body)
      requests.push(params)
      res.setHeader('Content-Type', 'application/json')
      if (params.get('grant_type') === 'authorization_code') {
        return res.end(
          JSON.stringify({
            access_token: 'access-1',
            refresh_token: 'refresh-1',
            expires_in: 3600,
            id_token: idToken({ email: 'Ada@Example.com', name: 'Ada' }),
          })
        )
      }
      if (params.get('refresh_token') === 'revoked') {
        res.statusCode = 400
        return res.end(JSON.stringify({ error: 'invalid_grant' }))
      }
      refreshes++
      res.end(
        JSON.stringify({
          access_token: `access-${refreshes + 1}`,
          refresh_token: `refresh-${refreshes + 1}`,
          expires_in: 3600,
        })
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/token`
    const info = OAUTH_PROVIDERS[provider]
    const before = { ...info }
    info.tokenUrl = url
    info.authorizeUrl = 'https://accounts.example/auth'
    // No real provider: a port nothing listens on, so the first sync fails at once.
    info.imap = { host: '127.0.0.1', port: 9, secure: true }
    info.smtp = { host: '127.0.0.1', port: 9, secure: true }
    cleanup(() => {
      Object.assign(info, before)
      server.close()
    })
    cleanup(
      overrideConfig(`email.oauth.${provider}`, {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tenant: 'common',
      })
    )
    return { requests }
  }

  test('connects Gmail: ticket, provider, callback, then XOAUTH2 to the provider’s servers', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const { requests } = await fakeTokens(cleanup)

    const state = await client.get('/api/mail/state')
    assert.isTrue(state.body().mail.providers.google)
    assert.isFalse(state.body().mail.providers.microsoft)

    const start = await client
      .post('/api/mail/oauth/google/start')
      .json({ client: 'web' })
      .withCsrfToken()
    start.assertStatus(200)
    const goUrl = new URL(start.body().url)
    const go = await client
      .get(`${goUrl.pathname}${goUrl.search}`)
      .header('accept', BROWSER)
      .redirects(0)
    go.assertStatus(302)
    const authorize = new URL(go.header('location')!)
    assert.equal(authorize.origin + authorize.pathname, 'https://accounts.example/auth')
    assert.equal(authorize.searchParams.get('client_id'), 'client-id')
    assert.include(authorize.searchParams.get('scope')!, 'https://mail.google.com/')
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256')
    const cookies = go.cookies()

    // The ticket starts one flow only.
    const again = await client
      .get(`${goUrl.pathname}${goUrl.search}`)
      .header('accept', BROWSER)
      .redirects(0)
    again.assertStatus(400)

    // Without the starting browser's cookie, the callback refuses.
    const stolen = await client
      .get(
        `/mail/oauth/google/callback?code=abc&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`
      )
      .header('accept', BROWSER)
      .redirects(0)
    stolen.assertStatus(400)

    const callback = await client
      .get(
        `/mail/oauth/google/callback?code=abc&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`
      )
      .header('accept', BROWSER)
      .cookie('mail_oauth_nonce', cookies.mail_oauth_nonce.value)
      .encryptedCookie('mail_oauth_nonce_client', 'web')
      .redirects(0)
    callback.assertStatus(302)
    assert.equal(callback.header('location'), '/settings/email/accounts?connected=google')
    const exchange = requests.find((r) => r.get('grant_type') === 'authorization_code')!
    assert.equal(exchange.get('code'), 'abc')
    assert.isNotNull(exchange.get('code_verifier'))

    await drainBackground()
    const account = await MailAccount.query().where('userId', user.id).firstOrFail()
    assert.equal(account.provider, 'google')
    assert.equal(account.emailAddress, 'ada@example.com')
    assert.isTrue(account.canFetch && account.canSend)

    // Google's own servers, with the token; a stale token is refreshed first.
    let target = await imapTarget(account)
    assert.deepInclude(target, { host: '127.0.0.1', port: 9, secure: true })
    assert.deepEqual(target.auth, { user: 'ada@example.com', accessToken: 'access-1' })
    account.oauthExpiresAt = DateTime.now().minus({ minutes: 1 })
    await account.save()
    target = await smtpTarget(account)
    assert.deepInclude(target, { host: '127.0.0.1', port: 9 })
    assert.deepEqual(target.auth, { user: 'ada@example.com', accessToken: 'access-2' })
    const refreshed = await MailAccount.findOrFail(account.id)
    assert.equal(refreshed.oauthRefreshToken, 'refresh-2')

    // A revoked grant: the account says so, and stops trying.
    account.oauthRefreshToken = 'revoked'
    account.oauthExpiresAt = DateTime.now().minus({ minutes: 1 })
    await account.save()
    await assert.rejects(() => imapTarget(account), /connect the account again/i)
    const revoked = await MailAccount.findOrFail(account.id)
    assert.isFalse(revoked.canFetch)
  }).timeout(30_000)

  test('Connect Microsoft 365 opens Microsoft in the browser, not the app', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    cleanup(
      overrideConfig('email.oauth.microsoft', {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        tenant: 'common',
      })
    )
    const start = await client
      .post('/api/mail/oauth/microsoft/start')
      .json({ client: 'desktop' })
      .withCsrfToken()
    const opened = new URL(start.body().url)
    const go = await client
      .get(`${opened.pathname}${opened.search}`)
      .header('accept', BROWSER)
      .redirects(0)
    go.assertStatus(302)
    const microsoft = new URL(go.header('location')!)
    assert.equal(
      microsoft.origin + microsoft.pathname,
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
    )
    // Where Microsoft sends the browser back to is the server's page too.
    const back = new URL(microsoft.searchParams.get('redirect_uri')!)
    assert.equal(back.pathname, '/mail/oauth/microsoft/callback')
    const declined = await client
      .get(`${back.pathname}?error=access_denied`)
      .header('accept', BROWSER)
      .redirects(0)
    assert.include(declined.text(), 'Microsoft 365 wasn’t connected')
  })

  test('from the apps: straight to Google, and the result goes back to the app that started it', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeTokens(cleanup)

    /** One connection from the desktop app, as far as the browser goes: its handed-back token. */
    async function signInInBrowser(challenge: string) {
      const start = await client
        .post('/api/mail/oauth/google/start')
        .json({ client: 'desktop', challenge })
        .withCsrfToken()
      start.assertStatus(200)
      const opened = new URL(start.body().url)
      const go = await client
        .get(`${opened.pathname}${opened.search}`)
        .header('accept', BROWSER)
        .redirects(0)
      go.assertStatus(302)
      const authorize = new URL(go.header('location')!)
      assert.equal(authorize.origin, 'https://accounts.example')
      const back = await client
        .get(
          `/mail/oauth/google/callback?code=abc&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`
        )
        .header('accept', BROWSER)
        .cookie('mail_oauth_nonce', go.cookies().mail_oauth_nonce.value)
        .encryptedCookie('mail_oauth_nonce_client', 'desktop')
        .redirects(0)
      back.assertStatus(302)
      const handed = new URL(back.header('location')!, 'http://localhost')
      assert.equal(handed.pathname, '/auth/app-callback')
      return handed.searchParams.get('token')!
    }
    const pair = () => {
      const verifier = randomBytes(32).toString('base64url')
      return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
    }
    const claim = (token: string, verifier: string) =>
      client.post('/api/mail/oauth/claim').json({ token, verifier }).withCsrfToken()

    // Nothing is saved where the browser ended up.
    const first = pair()
    const token = await signInInBrowser(first.challenge)
    assert.lengthOf(await MailAccount.all(), 0)

    // Another account can't claim it, even with the verifier; and a claim is once only.
    assert.isNull(await MailOAuthService.claim(user.id + 1, token, first.verifier))
    const burnt = await claim(token, first.verifier)
    burnt.assertStatus(404)

    // Without the verifier (someone else's app, or a leaked link): nothing.
    const second = pair()
    const stolen = await claim(await signInInBrowser(second.challenge), pair().verifier)
    stolen.assertStatus(404)
    assert.lengthOf(await MailAccount.all(), 0)

    // The app that started it, with its verifier: the account.
    const third = pair()
    const mine = await signInInBrowser(third.challenge)
    const claimed = await claim(mine, third.verifier)
    claimed.assertStatus(200)
    assert.equal(claimed.body().account.emailAddress, 'ada@example.com')
    assert.equal(claimed.body().account.provider, 'google')
    const again = await claim(mine, third.verifier)
    again.assertStatus(404)
  })

  test('{$self} from the desktop app: back to Chatter on a page like the app, then the account')
    .with(['google', 'microsoft', 'yahoo'] as const)
    .run(async ({ client, assert, cleanup }, provider) => {
      await localUser({ account: false })
      await fakeTokens(cleanup, provider)
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')

      const start = await client
        .post(`/api/mail/oauth/${provider}/start`)
        // The app listens on 127.0.0.1 for the token (desktop/src/handback.ts).
        .json({ client: 'desktop', challenge, handback: 54_321 })
        .withCsrfToken()
      const opened = new URL(start.body().url)
      const go = await client
        .get(`${opened.pathname}${opened.search}`)
        .header('accept', BROWSER)
        .redirects(0)
      go.assertStatus(302)
      const state = new URL(go.header('location')!).searchParams.get('state')!
      const back = await client
        .get(`/mail/oauth/${provider}/callback?code=abc&state=${encodeURIComponent(state)}`)
        .header('accept', BROWSER)
        .cookie('mail_oauth_nonce', go.cookies().mail_oauth_nonce.value)
        .encryptedCookie('mail_oauth_nonce_client', 'desktop')
        .redirects(0)
      const handed = new URL(back.header('location')!, 'http://localhost')
      assert.equal(handed.pathname, '/auth/app-callback')
      assert.equal(handed.searchParams.get('port'), '54321')
      const token = handed.searchParams.get('token')!

      // The page the browser lands on: the app's look, and straight on to the app's listener.
      const page = await client.get(`${handed.pathname}${handed.search}`).header('accept', BROWSER)
      const loopback = `http://127.0.0.1:54321/handback?token=${token}`
      assert.include(page.text(), '--paper:light-dark(')
      assert.match(page.text(), /<style nonce="[^"]+">/)
      assert.include(page.text(), `content="0;url=${loopback}"`)
      assert.include(page.text(), `href="${loopback}">Open Chatter`)
      assert.notInclude(page.text(), 'chatter://')

      const claimed = await client
        .post('/api/mail/oauth/claim')
        .json({ token, verifier })
        .withCsrfToken()
      claimed.assertStatus(200)
      assert.equal(claimed.body().account.provider, provider)

      // Declining at the provider: the same look, saying so.
      const declined = await client
        .get(`/mail/oauth/${provider}/callback?error=access_denied`)
        .header('accept', BROWSER)
        .redirects(0)
      assert.include(declined.text(), 'wasn’t connected')
      assert.match(declined.text(), /<style nonce="[^"]+">[^<]*--paper/)
    })

  test('an app’s ticket goes straight to the provider, whoever’s browser opens it', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeTokens(cleanup)
    const challenge = createHash('sha256').update('verifier').digest('base64url')
    // Someone else's account: on the web this would ask first (see below).
    const ticket = MailOAuthService.ticket(user.id + 1000, 'google', challenge)
    const go = await client
      .get(`/mail/oauth/google/go?ticket=${encodeURIComponent(ticket)}&client=desktop`)
      .header('accept', BROWSER)
      .redirects(0)
    go.assertStatus(302)
    assert.equal(new URL(go.header('location')!).origin, 'https://accounts.example')
  })

  test('a ticket opened in another browser asks whose account it is', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeTokens(cleanup)
    const ticket = MailOAuthService.ticket(user.id + 1000, 'google')
    const page = await client
      .get(`/mail/oauth/google/go?ticket=${encodeURIComponent(ticket)}&client=ios`)
      .header('accept', BROWSER)
      .redirects(0)
    page.assertStatus(200)
    assert.include(page.text(), 'Only continue if that')
  }).timeout(30_000)
})
