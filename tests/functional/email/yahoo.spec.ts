import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { drainBackground } from '#services/mail/background'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import { freshMail, localUser } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startYahooServer } from '#tests/imap'
import { startSmtpServer } from '#tests/smtp'

type Cleanup = (fn: () => void | Promise<void>) => void

const ADDRESS = 'ada@yahoo.com'
/** As Yahoo shows it, and what it stands for. */
const SHOWN = 'abcd efgh ijkl mnop'
const APP_PASSWORD = 'abcdefghijklmnop'

/** Yahoo's IMAP and SMTP servers, on this machine. */
async function fakeYahoo(cleanup: Cleanup, count = 0, options: { messageLimit?: number } = {}) {
  const imap = await startYahooServer(
    Array.from({ length: count }, (_, n) => ({ raw: rawMessage(n + 1) })),
    options
  )
  const smtp = await startSmtpServer({
    username: ADDRESS,
    password: APP_PASSWORD,
    onMail: async (mail) => yahoo.onMail(mail.raw),
  })
  const info = OAUTH_PROVIDERS.yahoo
  const before = { ...info }
  info.imap = { host: '127.0.0.1', port: imap.port, secure: false }
  info.smtp = { host: '127.0.0.1', port: smtp.port, secure: false }
  const wait = MailDeliveryService.yahooCopyWaitMs
  MailDeliveryService.yahooCopyWaitMs = 0
  cleanup(async () => {
    await drainBackground()
    MailDeliveryService.yahooCopyWaitMs = wait
    Object.assign(info, before)
    await imap.close()
    await smtp.close()
  })
  const yahoo = { imap, smtp, onMail: (_raw: string) => {} }
  return yahoo
}

test.group('Email tab: Yahoo Mail with an app password', (group) => {
  freshMail(group)

  const signIn = (client: any, password = SHOWN, emailAddress = 'Ada@Yahoo.com') =>
    client.post('/api/mail/yahoo/sign-in').json({ emailAddress, password }).withCsrfToken()

  test('is offered without any setup, by app password', async ({ client, assert }) => {
    await localUser({ account: false })
    const state = await client.get('/api/mail/state')
    assert.equal(state.body().mail.providers.yahoo, 'password')
    const oauth = await client
      .post('/api/mail/oauth/yahoo/start')
      .json({ client: 'web' })
      .withCsrfToken()
    oauth.assertStatus(404)
  })

  test('connects, syncs, sends, and never shows the password', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const yahoo = await fakeYahoo(cleanup, 2)

    const response = await signIn(client)
    response.assertStatus(200)
    const { account } = response.body()
    assert.equal(account.provider, 'yahoo')
    assert.equal(account.emailAddress, ADDRESS)
    assert.isTrue(account.canFetch && account.canSend && account.isDefault)
    assert.isTrue(account.inUnifiedInbox && account.notify)
    assert.isTrue(account.hasImapPassword)
    assert.notInclude(JSON.stringify(response.body()), APP_PASSWORD)
    assert.notInclude(JSON.stringify(await MailAccount.query().pojo()), APP_PASSWORD)

    // Its mail comes in by itself.
    await drainBackground()
    const inbox = await Message.query().where('userId', user.id).where('folder', 'inbox')
    assert.sameMembers(
      inbox.map((m) => m.subject),
      ['Outside message 1', 'Outside message 2']
    )

    // Read here is read at Yahoo; moved to Junk here goes to its Bulk folder.
    const first = inbox.find((m) => m.subject === 'Outside message 1')!
    await client.patch(`/api/mail/messages/${first.id}`).json({ isRead: true }).withCsrfToken()
    await client.patch(`/api/mail/messages/${first.id}`).json({ folder: 'junk' }).withCsrfToken()
    await drainBackground()
    assert.lengthOf(yahoo.imap.contents('INBOX'), 1)
    const [bulk] = yahoo.imap.contents('Bulk')
    assert.equal(bulk.subject, 'Outside message 1')
    assert.include(bulk.flags, '\\Seen')

    // Out through Yahoo's SMTP server, signed in; Yahoo files nothing, so Chatter does.
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const sent = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/send`)
      .json({ to: 'grace@example.org', subject: 'Hello', body: 'From Chatter' })
      .withCsrfToken()
    sent.assertStatus(200)
    await drainBackground()
    assert.lengthOf(yahoo.smtp.received, 1)
    assert.equal(yahoo.smtp.received[0].from, ADDRESS)
    assert.lengthOf(yahoo.imap.contents('Sent'), 1)

    // Editing: names and switches yes, servers and address no.
    const edited = await client
      .put(`/api/mail/accounts/${account.id}`)
      .json({
        emailAddress: 'someone@else.example',
        displayName: 'Ada L.',
        inUnifiedInbox: false,
        imapHost: 'evil.example',
      })
      .withCsrfToken()
    edited.assertStatus(200)
    const saved = await MailAccount.findOrFail(account.id)
    assert.equal(saved.displayName, 'Ada L.')
    assert.isFalse(saved.inUnifiedInbox)
    assert.equal(saved.imapHost, '127.0.0.1')
    assert.equal(saved.emailAddress, ADDRESS)
  }).timeout(30_000)

  test('when Yahoo files the sent copy itself, there’s no second one', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const yahoo = await fakeYahoo(cleanup)
    yahoo.onMail = (raw) => yahoo.imap.deliver(raw, 'Sent')
    await signIn(client)
    await drainBackground()

    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const id = draft.body().message.id
    await client
      .post(`/api/mail/drafts/${id}/send`)
      .json({ to: 'grace@example.org', subject: 'Once', body: 'Only once' })
      .withCsrfToken()
    await drainBackground()
    const copies = yahoo.imap.contents('Sent')
    assert.lengthOf(copies, 1)
    const message = await Message.findOrFail(id)
    assert.equal(message.imapUid, copies[0].uid)
  }).timeout(30_000)

  test('a folder with more than Yahoo lists at once comes in whole', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeYahoo(cleanup, 23, { messageLimit: 5 })
    const response = await signIn(client)
    await drainBackground()
    const count = async () => {
      const kept = await Message.query().where('userId', user.id)
      return kept.length
    }
    assert.equal(await count(), 23)

    // And nothing kept here is taken for deleted because Yahoo stopped listing.
    const again = await client
      .post(`/api/mail/accounts/${response.body().account.id}/sync`)
      .withCsrfToken()
    again.assertStatus(200)
    assert.equal(await count(), 23)
  }).timeout(30_000)

  test('a wrong password says to use an app password, and saves nothing', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    await fakeYahoo(cleanup)
    const wrong = await signIn(client, 'my usual password')
    wrong.assertStatus(422)
    assert.include(wrong.body().error, 'make an app password at Yahoo')
    assert.lengthOf(await MailAccount.all(), 0)

    const japan = await signIn(client, SHOWN, 'ada@yahoo.co.jp')
    japan.assertStatus(422)
    assert.include(japan.body().error, 'Another provider')
  }).timeout(30_000)

  test('a new app password, or one added by hand before, updates the same account', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const yahoo = await fakeYahoo(cleanup, 1)
    const byHand = await MailAccount.create({
      userId: user.id,
      provider: 'imap',
      emailAddress: ADDRESS,
      signature: 'Ada',
      isDefault: true,
      imapHost: '127.0.0.1',
      imapPort: yahoo.imap.port,
      imapSecure: false,
      imapUsername: ADDRESS,
      imapPassword: 'an old one',
    })
    const response = await signIn(client)
    response.assertStatus(200)
    assert.equal(response.body().account.id, byHand.id)
    assert.equal(response.body().account.provider, 'yahoo')
    assert.equal(response.body().account.signature, 'Ada')
    assert.lengthOf(await MailAccount.all(), 1)

    const again = await signIn(client)
    assert.equal(again.body().account.id, byHand.id)
    assert.lengthOf(await MailAccount.all(), 1)
  }).timeout(30_000)

  test('an app password deleted at Yahoo says so on the account', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    await fakeYahoo(cleanup)
    const response = await signIn(client)
    await drainBackground()
    const account = await MailAccount.findOrFail(response.body().account.id)
    account.imapPassword = 'deletedatyahoo'
    await account.save()
    const sync = await client.post(`/api/mail/accounts/${account.id}/sync`).withCsrfToken()
    sync.assertStatus(502)
    assert.include(sync.body().error, 'Make a new app password at Yahoo')
  }).timeout(30_000)
})

test.group('Email tab: Yahoo Mail by its own sign-in', (group) => {
  freshMail(group)

  test('with an approved app: Yahoo’s page, then its token instead of a password', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeYahoo(cleanup, 1)
    cleanup(overrideConfig('email.oauth.yahoo', { clientId: 'client-id', clientSecret: 'secret' }))

    // Yahoo's token and user info addresses. Its ID token leaves the address out here.
    const asked: URLSearchParams[] = []
    const server = http.createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/userinfo') {
        const known = req.headers.authorization === 'Bearer access-1'
        res.statusCode = known ? 200 : 401
        return res.end(JSON.stringify(known ? { email: 'Ada@Yahoo.com' } : {}))
      }
      asked.push(new URLSearchParams(body))
      res.end(
        JSON.stringify({
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          expires_in: 3600,
          id_token: `x.${Buffer.from(JSON.stringify({ sub: 'guid' })).toString('base64url')}.y`,
        })
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanup(() => void server.close())
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const before = { ...OAUTH_PROVIDERS.yahoo }
    OAUTH_PROVIDERS.yahoo.tokenUrl = `${origin}/token`
    OAUTH_PROVIDERS.yahoo.userInfoUrl = `${origin}/userinfo`
    cleanup(() => {
      OAUTH_PROVIDERS.yahoo.tokenUrl = before.tokenUrl
      OAUTH_PROVIDERS.yahoo.userInfoUrl = before.userInfoUrl
    })

    const state = await client.get('/api/mail/state')
    assert.equal(state.body().mail.providers.yahoo, 'oauth')

    const start = await client
      .post('/api/mail/oauth/yahoo/start')
      .json({ client: 'web' })
      .withCsrfToken()
    const opened = new URL(start.body().url)
    const go = await client
      .get(`${opened.pathname}${opened.search}`)
      .header('accept', 'text/html')
      .redirects(0)
    go.assertStatus(302)
    const authorize = new URL(go.header('location')!)
    assert.equal(
      authorize.origin + authorize.pathname,
      'https://api.login.yahoo.com/oauth2/request_auth'
    )
    assert.equal(authorize.searchParams.get('scope'), 'openid email profile mail-w')
    assert.isNotEmpty(authorize.searchParams.get('nonce'))
    assert.match(authorize.searchParams.get('redirect_uri')!, /\/mail\/oauth\/yahoo\/callback$/)

    const back = await client
      .get(
        `/mail/oauth/yahoo/callback?code=abc&state=${encodeURIComponent(authorize.searchParams.get('state')!)}`
      )
      .header('accept', 'text/html')
      .cookie('mail_oauth_nonce', go.cookies().mail_oauth_nonce.value)
      .encryptedCookie('mail_oauth_nonce_client', 'web')
      .redirects(0)
    back.assertStatus(302)
    assert.equal(back.header('location'), '/settings/email/accounts?connected=yahoo')

    // Signed in to IMAP with the token, and the mail is here.
    await drainBackground()
    const account = await MailAccount.findByOrFail('userId', user.id)
    assert.equal(account.emailAddress, ADDRESS)
    assert.isNull(account.lastSyncError)
    assert.isTrue(account.isOAuth && account.canFetch)
    assert.isNull(account.imapPassword)
    assert.lengthOf(await Message.query().where('mailAccountId', account.id), 1)

    // A refresh names the redirect address, as Yahoo documents it.
    account.oauthExpiresAt = null
    await account.save()
    await MailOAuthService.accessToken(account)
    const refresh = asked.find((body) => body.get('grant_type') === 'refresh_token')!
    assert.match(refresh.get('redirect_uri')!, /\/mail\/oauth\/yahoo\/callback$/)
    assert.isNull(refresh.get('scope'))
  }).timeout(30_000)
})
