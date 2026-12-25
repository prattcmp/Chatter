import { test } from '@japa/runner'
import User from '#models/user'
import Message from '#models/mail/message'
import MailOAuthService from '#services/mail/mail_oauth_service'
import { overrideConfig } from '#tests/helpers'
import { freshMail } from '#tests/email_helpers'
import { rawMessage, startImapServer } from '#tests/imap'

const TOKEN = 'local-engine-token-0123456789'
const bearer = `Bearer ${TOKEN}`

/**
 * Local mail mode: this server run by the desktop app as its own mail
 * engine. Only the Email tab's data is served, and only to the app holding
 * the token; it has one user, made on first use.
 */
test.group('Local mail mode (the desktop app’s mail engine)', (group) => {
  freshMail(group)
  group.each.setup(() =>
    overrideConfig('local_mail', {
      enabled: true,
      token: TOKEN,
      origin: 'app://chatter',
      name: 'Me',
    })
  )

  test('the Email tab’s data needs the token', async ({ client }) => {
    const accounts = (authorization?: string) => {
      const request = client.get('/api/mail/accounts').accept('json')
      return authorization ? request.header('authorization', authorization) : request
    }
    for (const wrong of [undefined, 'Bearer wrong', TOKEN, `Basic ${TOKEN}`]) {
      const refused = await accounts(wrong)
      refused.assertStatus(401)
    }
    const ok = await accounts(bearer)
    ok.assertStatus(200)
    ok.assertBody({ accounts: [] })
  })

  test('nothing but mail is served, with or without the token', async ({ client }) => {
    for (const path of ['/', '/chats', '/login', '/app-state', '/settings/security', '/m/x']) {
      const page = await client.get(path).header('authorization', bearer)
      page.assertStatus(404)
    }
    const calendar = await client
      .get('/api/calendar/sync')
      .accept('json')
      .header('authorization', bearer)
    calendar.assertStatus(404)
    const health = await client.get('/health')
    health.assertStatus(200)
  })

  test('makes its one user on first use, then adds and syncs a mailbox without CSRF', async ({
    client,
    assert,
    cleanup,
  }) => {
    assert.lengthOf(await User.all(), 0)

    const imap = await startImapServer([{ raw: rawMessage(1), flags: [] }])
    cleanup(() => imap.close())
    const added = await client.post('/api/mail/accounts').header('authorization', bearer).json({
      emailAddress: 'ada@example.com',
      imapHost: '127.0.0.1',
      imapPort: imap.port,
      imapSecure: false,
      imapUsername: 'testuser',
      imapPassword: 'testpass',
    })
    added.assertStatus(201)

    const users = await User.all()
    assert.lengthOf(users, 1)
    assert.equal(users[0].fullName, 'Me')

    const synced = await client.post('/api/mail/sync').header('authorization', bearer)
    synced.assertStatus(200)
    synced.assertBodyContains({ fetched: 1, error: null })
    const stored = await Message.query().where('userId', users[0].id)
    assert.deepEqual(
      stored.map((m) => m.subject),
      ['Outside message 1']
    )

    const list = await client
      .get('/api/mail/messages')
      .qs({ folder: 'inbox' })
      .accept('json')
      .header('authorization', bearer)
    list.assertStatus(200)
    assert.equal(list.body().messages[0].subject, 'Outside message 1')
  })

  test('Gmail and Microsoft sign in as a public app: an id is enough here', async ({
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('email.oauth.google', { clientId: 'desktop-client', clientSecret: '' }))
    cleanup(
      overrideConfig('email.oauth.microsoft', {
        clientId: 'public-client',
        clientSecret: '',
        tenant: 'common',
      })
    )
    assert.sameMembers(MailOAuthService.enabled(), ['google', 'microsoft'])

    // On the Chatter server, a missing secret still means not set up.
    cleanup(overrideConfig('local_mail', { enabled: false, token: '', origin: '', name: '' }))
    assert.deepEqual(MailOAuthService.enabled(), [])
  })
})

test.group('Local mail mode off', (group) => {
  freshMail(group)

  test('a bearer token opens nothing on the Chatter server', async ({ client }) => {
    const response = await client
      .get('/api/mail/accounts')
      .accept('json')
      .header('authorization', bearer)
    // Sign-in is off in these tests, but no default user exists yet: not let in.
    response.assertStatus(401)
  })
})
