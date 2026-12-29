import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { drainBackground } from '#services/mail/background'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import { api, pluck } from '#tests/api'
import { atProvider, freshMail, localUser, open, send } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessages, startImapServer, startYahooServer } from '#tests/imap'
import { startSmtpServer } from '#tests/smtp'

type Cleanup = (fn: () => void | Promise<void>) => void

/** As the provider shows it, and what it stands for. */
const SHOWN = 'abcd efgh ijkl mnop'
const APP_PASSWORD = 'abcdefghijklmnop'

const GMAIL = {
  ...{ name: 'gmail', typed: 'Ada@Gmail.com', address: 'ada@gmail.com' },
  /** What the account is afterwards: at Gmail, one like any other IMAP server's. */
  provider: 'imap',
  servers: OAUTH_PROVIDERS.google,
  refusal: 'make an app password at Google',
  notHere: { address: 'ada@outlook.com', error: 'isn’t at Google' },
} as const
const YAHOO = {
  ...{ name: 'yahoo', typed: 'Ada@Yahoo.com', address: 'ada@yahoo.com' },
  provider: 'yahoo',
  servers: OAUTH_PROVIDERS.yahoo,
  refusal: 'make an app password at Yahoo',
  notHere: { address: 'ada@yahoo.co.jp', error: 'Another provider' },
} as const
type Provider = typeof GMAIL | typeof YAHOO

/** The provider's IMAP and SMTP servers, on this machine, taking the app password. */
async function serversOf(
  { name, address, servers }: Provider,
  cleanup: Cleanup,
  count = 0,
  options: { messageLimit?: number } = {}
) {
  const imap =
    name === 'yahoo'
      ? await startYahooServer(rawMessages(count), options)
      : await startImapServer(
          rawMessages(count),
          {
            '[Gmail]/Sent Mail': { specialUse: '\\Sent' },
            '[Gmail]/Trash': { specialUse: '\\Trash' },
          },
          {
            plugins: ['AUTH-PLAIN', 'SASL-IR', 'IDLE', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'ENABLE'],
            users: { [address]: { password: APP_PASSWORD } },
          }
        )
  const smtp = await startSmtpServer({
    username: address,
    password: APP_PASSWORD,
    onMail: async (mail) => there.onMail(mail.raw),
  })
  const before = { imap: servers.imap, smtp: servers.smtp }
  servers.imap = { host: '127.0.0.1', port: imap.port, secure: false }
  servers.smtp = { host: '127.0.0.1', port: smtp.port, secure: false }
  const wait = MailDeliveryService.yahooCopyWaitMs
  MailDeliveryService.yahooCopyWaitMs = 0
  cleanup(async () => {
    await drainBackground()
    MailDeliveryService.yahooCopyWaitMs = wait
    Object.assign(servers, before)
    await imap.close()
    await smtp.close()
  })
  const there = { imap, smtp, onMail: (_raw: string) => {} }
  return there
}

const signIn = (
  client: ApiClient,
  { name, typed }: Provider,
  { password = SHOWN, emailAddress = typed as string } = {}
) => api(client).post(`/api/mail/${name}/sign-in`, { emailAddress, password })

const OAUTH_APP = { clientId: 'client-id', clientSecret: 'secret' }

test.group('Email tab: Gmail and Yahoo Mail with an app password', (group) => {
  freshMail(group)

  test('offered without any setup; Google’s own sign-in goes first where that is', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const providers = async () => {
      const state = await api(client).get('/api/mail/state')
      return state.body().mail.providers
    }
    assert.include(await providers(), { google: false, gmail: 'password', yahoo: 'password' })
    const yahoo = await api(client).post('/api/mail/oauth/yahoo/start', { client: 'web' })
    yahoo.assertStatus(404)

    const restore = overrideConfig('email.oauth.google', OAUTH_APP)
    assert.include(await providers(), { google: true, gmail: 'oauth' })
    restore()

    // GOOGLE_MAIL_OAUTH=false: the app is there (for "Sign in with Google"), but not for Gmail.
    cleanup(overrideConfig('email.oauth.google', { ...OAUTH_APP, offered: false }))
    assert.include(await providers(), { google: false, gmail: 'password' })
    const google = await api(client).post('/api/mail/oauth/google/start', { client: 'web' })
    google.assertStatus(404)
    await serversOf(GMAIL, cleanup)
    const byPassword = await signIn(client, GMAIL)
    byPassword.assertStatus(200)
  })

  test('{name} connects, syncs, sends, and never shows the password')
    .with([GMAIL, YAHOO])
    .run(async ({ client, assert, cleanup }, provider) => {
      const user = await localUser({ account: false })
      const { imap, smtp } = await serversOf(provider, cleanup, 2)

      const response = await signIn(client, provider)
      response.assertStatus(200)
      const { account } = response.body()
      assert.include(account, {
        provider: provider.provider,
        emailAddress: provider.address,
        ...{ canFetch: true, canSend: true, isDefault: true },
        ...{ inUnifiedInbox: true, notify: true, hasImapPassword: true },
      })
      if (provider === GMAIL) {
        const [host, username] = ['127.0.0.1', provider.address]
        assert.include(account, { imapHost: host, imapUsername: username, hasSmtpPassword: true })
      }
      assert.notInclude(JSON.stringify(response.body()), APP_PASSWORD)
      assert.notInclude(JSON.stringify(await MailAccount.query().pojo()), APP_PASSWORD)

      // Its mail comes in by itself.
      await drainBackground()
      const inbox = await Message.query().where('userId', user.id).where('folder', 'inbox')
      assert.sameMembers(pluck(inbox, 'subject'), ['Outside message 1', 'Outside message 2'])

      const mail = { to: 'grace@example.org', subject: 'Hello', body: 'From Chatter' }
      const sent = await send(client, mail)
      sent.assertStatus(200)
      await drainBackground()
      assert.deepEqual(pluck(smtp.received, 'from'), [provider.address])
      if (provider === GMAIL) return

      // Yahoo filed no copy of it, so Chatter did.
      assert.lengthOf(imap.contents('Sent'), 1)

      // Read here is read at Yahoo; moved to Junk here goes to its Bulk folder.
      const first = inbox.find((m) => m.subject === 'Outside message 1')!
      await api(client).patch(`/api/mail/messages/${first.id}`, { isRead: true })
      await api(client).patch(`/api/mail/messages/${first.id}`, { folder: 'junk' })
      await drainBackground()
      assert.lengthOf(imap.contents('INBOX'), 1)
      const [bulk] = imap.contents('Bulk')
      assert.equal(bulk.subject, 'Outside message 1')
      assert.include(bulk.flags, '\\Seen')

      // Editing: names and switches yes, servers and address no.
      const edited = await api(client).put(`/api/mail/accounts/${account.id}`, {
        emailAddress: 'someone@else.example',
        displayName: 'Ada L.',
        inUnifiedInbox: false,
        imapHost: 'evil.example',
      })
      edited.assertStatus(200)
      const saved = await MailAccount.findOrFail(account.id)
      assert.include(saved.serialize(), { displayName: 'Ada L.', emailAddress: provider.address })
      assert.isFalse(saved.inUnifiedInbox)
      assert.equal(saved.imapHost, '127.0.0.1')
    })

  test('{name}: a wrong password says to make an app password, and saves nothing')
    .with([GMAIL, YAHOO])
    .run(async ({ client, assert, cleanup }, provider) => {
      await localUser({ account: false })
      await serversOf(provider, cleanup)
      const { refusal, notHere } = provider
      const wrong = await signIn(client, provider, { password: 'my usual password' })
      wrong.assertStatus(422)
      assert.include(wrong.body().error, refusal)
      const elsewhere = await signIn(client, provider, { emailAddress: notHere.address })
      elsewhere.assertStatus(422)
      assert.include(elsewhere.body().error, notHere.error)
      assert.lengthOf(await MailAccount.all(), 0)
    })

  test('{name}: signing in updates the account that is there, however it was added')
    .with([GMAIL, YAHOO])
    .run(async ({ client, assert, cleanup }, provider) => {
      const user = await localUser({ account: false })
      const { imap } = await serversOf(provider, cleanup, 1)
      const there = await MailAccount.create({
        userId: user.id,
        emailAddress: provider.address,
        signature: 'Ada',
        isDefault: true,
        ...(provider === GMAIL
          ? // Signed in with Google once, then signed out by it.
            {
              provider: 'google',
              oauthRefreshToken: null,
              lastSyncError: 'Gmail signed Chatter out.',
            }
          : {
              provider: 'imap',
              imapHost: '127.0.0.1',
              imapPort: imap.port,
              imapSecure: false,
              imapUsername: provider.address,
              imapPassword: 'an old one',
            }),
      })
      for (let i = 0; i < 2; i++) {
        const response = await signIn(client, provider)
        response.assertStatus(200)
        const { id, signature, lastSyncError, ...account } = response.body().account
        assert.deepEqual([id, signature, lastSyncError], [there.id, 'Ada', null])
        assert.equal(account.provider, provider.provider)
      }

      if (provider === GMAIL) {
        // And Google's sign-in working again makes it a Gmail one once more, without the password.
        const account = await MailOAuthService.save(user.id, {
          provider: 'google',
          email: provider.address,
          name: null,
          refreshToken: 'refresh-1',
          accessToken: 'access-1',
          expiresIn: 3600,
          alwaysOn: true,
        })
        assert.equal(account.id, there.id)
        assert.equal(account.provider, 'google')
        assert.isNull(account.imapPassword)
        assert.isNull(account.smtpPassword)
        assert.isTrue(account.oauthExpiresAt! > DateTime.now())
      }
      assert.lengthOf(await MailAccount.all(), 1)
    })

  test('Google’s sign-in failing on the website offers the app password', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    cleanup(overrideConfig('email.oauth.google', OAUTH_APP))
    cleanup(overrideConfig('email.oauth.microsoft', OAUTH_APP))
    const failed = async (provider: string, from: string, why = '') => {
      const path = `/mail/oauth/${provider}/callback?error=access_denied${why}`
      const page = await open(client, path).encryptedCookie('mail_oauth_nonce_client', from)
      page.assertStatus(200)
      return page.text()
    }
    const page = await failed('google', 'web', '&error_description=Blocked+by+admin')
    assert.include(page, 'Blocked by admin')
    assert.include(page, 'href="/settings/email/accounts?gmail=app-password"')

    const fromApp = await failed('google', 'ios')
    assert.include(fromApp, 'Use an app password')
    assert.notInclude(fromApp, 'gmail=app-password')

    // Not for the others, which have no such way in.
    assert.notInclude(await failed('microsoft', 'web'), 'app password')
  })
})

test.group('Email tab: Yahoo Mail', (group) => {
  freshMail(group)

  test('when Yahoo files the sent copy itself, there’s no second one', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const yahoo = await serversOf(YAHOO, cleanup)
    yahoo.onMail = (raw) => yahoo.imap.deliver(raw, 'Sent')
    await signIn(client, YAHOO)
    await drainBackground()
    const sent = await send(client, { to: 'grace@example.org', subject: 'Once' })
    await drainBackground()
    const copies = yahoo.imap.contents('Sent')
    assert.lengthOf(copies, 1)
    const message = await Message.findOrFail(sent.body().message.id)
    assert.equal(message.imapUid, copies[0].uid)
  })

  test('more than Yahoo lists at once comes in whole; a password deleted there is reported', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    await serversOf(YAHOO, cleanup, 23, { messageLimit: 5 })
    const response = await signIn(client, YAHOO)
    await drainBackground()
    const { id } = response.body().account
    const sync = () => api(client).post(`/api/mail/accounts/${id}/sync`)
    assert.lengthOf(await Message.all(), 23)

    // And nothing kept here is taken for deleted because Yahoo stopped listing.
    const again = await sync()
    again.assertStatus(200)
    assert.lengthOf(await Message.all(), 23)

    const account = await MailAccount.findOrFail(id)
    await account.merge({ imapPassword: 'deletedatyahoo' }).save()
    const refused = await sync()
    refused.assertStatus(502)
    assert.include(refused.body().error, 'Make a new app password at Yahoo')
  })

  test('with an approved app: Yahoo’s page, then its token instead of a password', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await serversOf(YAHOO, cleanup, 1)
    cleanup(overrideConfig('email.oauth.yahoo', OAUTH_APP))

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
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const { tokenUrl, userInfoUrl } = OAUTH_PROVIDERS.yahoo
    Object.assign(OAUTH_PROVIDERS.yahoo, {
      tokenUrl: `${origin}/token`,
      userInfoUrl: `${origin}/userinfo`,
    })
    cleanup(() => {
      Object.assign(OAUTH_PROVIDERS.yahoo, { tokenUrl, userInfoUrl })
      server.close()
    })

    const state = await api(client).get('/api/mail/state')
    assert.equal(state.body().mail.providers.yahoo, 'oauth')

    const { authorize, back } = await atProvider(client, 'yahoo', { client: 'web' })
    const page = 'https://api.login.yahoo.com/oauth2/request_auth'
    assert.equal(authorize.origin + authorize.pathname, page)
    assert.equal(authorize.searchParams.get('scope'), 'openid email profile mail-w')
    assert.isNotEmpty(authorize.searchParams.get('nonce'))
    assert.match(authorize.searchParams.get('redirect_uri')!, /\/mail\/oauth\/yahoo\/callback$/)

    const connected = await back()
    connected.assertStatus(302)
    assert.equal(connected.header('location'), '/settings/email/accounts?connected=yahoo')

    // Signed in to IMAP with the token, and the mail is here.
    await drainBackground()
    const account = await MailAccount.findByOrFail('userId', user.id)
    assert.equal(account.emailAddress, YAHOO.address)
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
  })
})
