import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { drainBackground } from '#services/mail/background'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import { freshMail, localUser } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { startSmtpServer } from '#tests/smtp'

type Cleanup = (fn: () => void | Promise<void>) => void

const ADDRESS = 'ada@gmail.com'
/** As Google shows it, and what it stands for. */
const SHOWN = 'abcd efgh ijkl mnop'
const APP_PASSWORD = 'abcdefghijklmnop'

/** Gmail's IMAP and SMTP servers, on this machine, taking the app password. */
async function fakeGmail(cleanup: Cleanup, count = 0) {
  const imap = await startImapServer(
    Array.from({ length: count }, (_, n) => ({ raw: rawMessage(n + 1) })),
    { '[Gmail]/Sent Mail': { specialUse: '\\Sent' }, '[Gmail]/Trash': { specialUse: '\\Trash' } },
    {
      plugins: ['AUTH-PLAIN', 'SASL-IR', 'IDLE', 'SPECIAL-USE', 'MOVE', 'UIDPLUS', 'ENABLE'],
      users: { [ADDRESS]: { password: APP_PASSWORD } },
    }
  )
  const smtp = await startSmtpServer({ username: ADDRESS, password: APP_PASSWORD })
  const info = OAUTH_PROVIDERS.google
  const before = { imap: info.imap, smtp: info.smtp }
  info.imap = { host: '127.0.0.1', port: imap.port, secure: false }
  info.smtp = { host: '127.0.0.1', port: smtp.port, secure: false }
  cleanup(async () => {
    await drainBackground()
    Object.assign(info, before)
    await imap.close()
    await smtp.close()
  })
  return { imap, smtp }
}

test.group('Email tab: Gmail with an app password', (group) => {
  freshMail(group)

  const signIn = (client: any, password = SHOWN, emailAddress = 'Ada@Gmail.com') =>
    client.post('/api/mail/gmail/sign-in').json({ emailAddress, password }).withCsrfToken()

  test('is offered without any setup, and beside Google’s sign-in where that is', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const before = await client.get('/api/mail/state')
    assert.isFalse(before.body().mail.providers.google)
    assert.equal(before.body().mail.providers.gmail, 'password')

    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    const after = await client.get('/api/mail/state')
    assert.isTrue(after.body().mail.providers.google)
    assert.equal(after.body().mail.providers.gmail, 'oauth')
  })

  test('with Google’s sign-in turned off, only the app password is offered', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    await fakeGmail(cleanup)
    // GOOGLE_MAIL_OAUTH=false: the app is there (for "Sign in with Google"), but not for Gmail.
    cleanup(
      overrideConfig('email.oauth.google', {
        clientId: 'client-id',
        clientSecret: 'secret',
        offered: false,
      })
    )
    const state = await client.get('/api/mail/state')
    assert.isFalse(state.body().mail.providers.google)
    assert.equal(state.body().mail.providers.gmail, 'password')

    const start = await client
      .post('/api/mail/oauth/google/start')
      .json({ client: 'web' })
      .withCsrfToken()
    start.assertStatus(404)

    const byPassword = await signIn(client)
    byPassword.assertStatus(200)
  }).timeout(30_000)

  test('connects as IMAP at Gmail’s servers, syncs, sends, and never shows the password', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    const gmail = await fakeGmail(cleanup, 2)

    const response = await signIn(client)
    response.assertStatus(200)
    const { account } = response.body()
    assert.equal(account.provider, 'imap')
    assert.equal(account.emailAddress, ADDRESS)
    assert.equal(account.imapHost, '127.0.0.1')
    assert.equal(account.imapUsername, ADDRESS)
    assert.isTrue(account.hasImapPassword && account.hasSmtpPassword)
    assert.isTrue(account.canFetch && account.canSend && account.isDefault)
    assert.notInclude(JSON.stringify(response.body()), APP_PASSWORD)

    await drainBackground()
    const inbox = await Message.query().where('userId', user.id).where('folder', 'inbox')
    assert.sameMembers(
      inbox.map((m) => m.subject),
      ['Outside message 1', 'Outside message 2']
    )

    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const sent = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/send`)
      .json({ to: 'grace@example.org', subject: 'Hello', body: 'From Chatter' })
      .withCsrfToken()
    sent.assertStatus(200)
    await drainBackground()
    assert.lengthOf(gmail.smtp.received, 1)
    assert.equal(gmail.smtp.received[0].from, ADDRESS)
  }).timeout(30_000)

  test('a wrong password says to make an app password, and saves nothing', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    await fakeGmail(cleanup)
    const wrong = await signIn(client, 'my usual password')
    wrong.assertStatus(422)
    assert.include(wrong.body().error, 'make an app password at Google')
    assert.lengthOf(await MailAccount.all(), 0)

    const elsewhere = await signIn(client, SHOWN, 'ada@outlook.com')
    elsewhere.assertStatus(422)
    assert.include(elsewhere.body().error, 'isn’t at Google')
  }).timeout(30_000)

  test('Google’s sign-in and an app password take turns on the same account', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser({ account: false })
    await fakeGmail(cleanup, 1)
    // Signed in with Google once, then signed out by it.
    const byGoogle = await MailAccount.create({
      userId: user.id,
      provider: 'google',
      emailAddress: ADDRESS,
      signature: 'Ada',
      isDefault: true,
      oauthRefreshToken: null,
      lastSyncError: 'Gmail signed Chatter out.',
    })

    const response = await signIn(client)
    response.assertStatus(200)
    assert.equal(response.body().account.id, byGoogle.id)
    assert.equal(response.body().account.provider, 'imap')
    assert.equal(response.body().account.signature, 'Ada')
    assert.isNull(response.body().account.lastSyncError)
    assert.lengthOf(await MailAccount.all(), 1)

    // And Google's sign-in working again makes it a Gmail one once more, without the password.
    const account = await MailOAuthService.save(user.id, {
      provider: 'google',
      email: ADDRESS,
      name: null,
      refreshToken: 'refresh-1',
      accessToken: 'access-1',
      expiresIn: 3600,
      alwaysOn: true,
    })
    assert.equal(account.id, byGoogle.id)
    assert.equal(account.provider, 'google')
    assert.isNull(account.imapPassword)
    assert.isNull(account.smtpPassword)
    assert.isTrue(account.oauthExpiresAt! > DateTime.now())
    assert.lengthOf(await MailAccount.all(), 1)
  }).timeout(30_000)

  test('Google’s sign-in failing on the website offers the app password', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    const page = await client
      .get('/mail/oauth/google/callback?error=access_denied&error_description=Blocked+by+admin')
      .header('accept', 'text/html')
      .encryptedCookie('mail_oauth_nonce_client', 'web')
    page.assertStatus(200)
    assert.include(page.text(), 'Blocked by admin')
    assert.include(page.text(), 'href="/settings/email/accounts?gmail=app-password"')

    const fromApp = await client
      .get('/mail/oauth/google/callback?error=access_denied')
      .header('accept', 'text/html')
      .encryptedCookie('mail_oauth_nonce_client', 'ios')
    assert.include(fromApp.text(), 'Use an app password')
    assert.notInclude(fromApp.text(), 'gmail=app-password')

    // Not for the others, which have no such way in.
    cleanup(
      overrideConfig('email.oauth.microsoft', { clientId: 'client-id', clientSecret: 'secret' })
    )
    const microsoft = await client
      .get('/mail/oauth/microsoft/callback?error=access_denied')
      .header('accept', 'text/html')
    assert.notInclude(microsoft.text(), 'app password')
  })
})
