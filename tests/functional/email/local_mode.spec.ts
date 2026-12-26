import { test } from '@japa/runner'
import User from '#models/user'
import Message from '#models/mail/message'
import LocalAi from '#services/mail/local_ai'
import MailOAuthService from '#services/mail/mail_oauth_service'
import { overrideConfig } from '#tests/helpers'
import { freshMail, localUser } from '#tests/email_helpers'
import { FakeProton } from '#tests/proton_fake'
import CustomFolder from '#models/mail/custom_folder'
import Label from '#models/mail/label'
import MailSettings from '#models/mail/mail_settings'
import Rule from '#models/mail/rule'
import Template from '#models/mail/template'
import TrustedSender from '#models/mail/trusted_sender'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import { ProtonLogin } from '#proton/login'
import { emptyState } from '#proton/account'
import { newBridgePassword } from '#proton/bridge'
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

  test('its AI answers about an email the app sends along, which no Chatter server takes', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(() => void (LocalAi.fake = null))
    LocalAi.fake = (question, email) =>
      question.includes('newsletter') && email.body === 'Unsubscribe'
    const email = { from: 'a@example.org', to: '', subject: '', body: 'Unsubscribe' }
    const ask = (authorization: string) =>
      client
        .post('/api/mail/ai/models/qwen3-0.6b/ask')
        .accept('json')
        .header('authorization', authorization)
        .json({ question: 'Is it a newsletter?', email })
    const answered = await ask(bearer)
    answered.assertStatus(200)
    assert.isTrue(answered.body().answer)
    const refused = await ask('Bearer wrong')
    refused.assertStatus(401)
    LocalAi.fake = null
    const missing = await ask(bearer)
    missing.assertStatus(422)

    cleanup(overrideConfig('local_mail', { enabled: false, token: '', origin: '', name: '' }))
    await localUser()
    const elsewhere = await client
      .post('/api/mail/ai/models/qwen3-0.6b/ask')
      .withCsrfToken()
      .json({ question: 'Is it a newsletter?', email })
    elsewhere.assertStatus(404)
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

test.group('Local mail mode: settings copied from the server, Proton brought over', (group) => {
  freshMail(group)
  group.each.setup(() =>
    overrideConfig('local_mail', {
      enabled: true,
      token: TOKEN,
      origin: 'app://chatter',
      name: 'Me',
    })
  )
  group.each.teardown(() => ProtonBridgeService.stop())

  const settings = (overrides: Record<string, unknown> = {}) => ({
    labels: [{ id: 7, name: 'Work', color: 'blue' }],
    folders: [{ id: 3, name: 'Receipts' }],
    rules: [
      {
        id: 11,
        name: 'Receipts',
        enabled: true,
        position: 0,
        match: 'any',
        stopProcessing: false,
        // An account of the server's (5), and one kept here (-2, as the app numbers it).
        conditions: [
          { field: 'account', value: 5 },
          { field: 'account', value: -2 },
          { field: 'subject', op: 'contains', value: 'receipt' },
        ],
        actions: [
          { type: 'move', folder: 'custom', customFolderId: 3 },
          { type: 'label', labelId: 7 },
        ],
      },
    ],
    templates: [{ id: 4, name: 'Thanks', subject: 'Thank you', body: 'Thanks!' }],
    trustedSenders: ['News@Example.com'],
    vacation: {
      enabled: true,
      startsAt: null,
      endsAt: null,
      subject: 'Away',
      body: 'Back soon.',
      contactsOnly: true,
    },
    ...overrides,
  })

  test('copies labels, rules, templates, trusted senders and the vacation reply', async ({
    client,
    assert,
  }) => {
    const mirrored = await client
      .put('/api/mail/mirror')
      .header('authorization', bearer)
      .json(settings())
    mirrored.assertStatus(200)

    const user = await User.firstOrFail()
    const label = await Label.findOrFail(7)
    assert.deepInclude(label.serialize(), { name: 'Work', color: 'blue' })

    // The server's folder 3 is this engine's folder of the same name.
    const folder = await CustomFolder.findByOrFail('name', 'Receipts')
    const rule = await Rule.findOrFail(11)
    assert.deepEqual(rule.actions, [
      { type: 'move', folder: 'custom', customFolderId: folder.id },
      { type: 'label', labelId: 7 },
    ])
    assert.deepEqual(
      rule.conditions.filter((c) => c.field === 'account').map((c) => c.value),
      [0, 2]
    )

    const template = await Template.findOrFail(4)
    assert.equal(template.subject, 'Thank you')
    const senders = await TrustedSender.query().where('userId', user.id)
    assert.deepEqual(
      senders.map((s) => s.address),
      ['news@example.com']
    )
    const vacation = await MailSettings.findOrFail(user.id)
    assert.isTrue(vacation.vacationEnabled)
    assert.equal(vacation.vacationSubject, 'Away')

    // Gone on the server: gone here (a label, with it on messages; a rule; a template).
    const again = await client
      .put('/api/mail/mirror')
      .header('authorization', bearer)
      .json(
        settings({
          labels: [],
          rules: [],
          templates: [],
          // A vacation reply never written: its empty texts arrive as null.
          vacation: {
            enabled: false,
            startsAt: null,
            endsAt: null,
            subject: '',
            body: '',
            contactsOnly: false,
          },
        })
      )
    again.assertStatus(200)
    assert.isNull(await Label.find(7))
    assert.isNull(await Rule.find(11))
    assert.isNull(await Template.find(4))
  })

  test('nothing is copied onto the Chatter server itself', async ({ client, cleanup }) => {
    cleanup(overrideConfig('local_mail', { enabled: false, token: '', origin: '', name: '' }))
    await localUser({ account: false })
    const refused = await client.put('/api/mail/mirror').json(settings()).withCsrfToken()
    refused.assertStatus(404)
    const adopt = await client.post('/api/mail/proton/adopt').json({}).withCsrfToken()
    adopt.assertStatus(404)
  })

  test('while Proton Mail isn’t offered, nothing is brought over (or signed in)', async ({
    client,
    assert,
  }) => {
    const record = {
      secrets: { auth: { UID: 'u', AccessToken: 'a', RefreshToken: 'r' }, keyPass: 'k' },
      state: emptyState('user-1', 'ada@proton.me', 'Ada'),
      bridgePassword: newBridgePassword(),
    }
    const refused = await client
      .post('/api/mail/proton/adopt')
      .header('authorization', bearer)
      .json(record)
    refused.assertStatus(409)
    assert.isFalse(ProtonBridgeService.running)
    const accounts = await client
      .get('/api/mail/accounts')
      .accept('json')
      .header('authorization', bearer)
    accounts.assertBody({ accounts: [] })
  })

  test('brings over an account of the earlier desktop bridge, once, as it was', async ({
    client,
    assert,
    cleanup,
  }) => {
    const proton = await new FakeProton().start()
    cleanup(() => proton.stop())
    cleanup(
      overrideConfig('email.proton', {
        ...ProtonBridgeService.config,
        enabled: true,
        imapPort: 0,
        smtpPort: 0,
        apiUrl: proton.url,
      })
    )
    // What the earlier bridge kept for it.
    const login = new ProtonLogin({ baseUrl: proton.url })
    assert.equal(await login.start(proton.username, proton.password), 'done')
    const result = login.result!
    const record = {
      secrets: { auth: result.client.session, keyPass: result.keyPass },
      state: emptyState(result.userId, result.email, result.displayName),
      bridgePassword: newBridgePassword(),
    }

    const adopted = await client
      .post('/api/mail/proton/adopt')
      .header('authorization', bearer)
      .json(record)
    adopted.assertStatus(200)
    const account = adopted.body().account
    assert.equal(account.provider, 'proton')
    assert.equal(account.emailAddress, result.email.toLowerCase())

    // Again (a launch where removing the old file failed): the same account.
    const twice = await client
      .post('/api/mail/proton/adopt')
      .header('authorization', bearer)
      .json(record)
    twice.assertStatus(200)
    assert.equal(twice.body().account.id, account.id)

    // Mail apps on this computer keep the bridge password they had.
    const apps = await client
      .get(`/api/mail/accounts/${account.id}/mail-apps`)
      .accept('json')
      .header('authorization', bearer)
    apps.assertStatus(200)
    assert.equal(apps.body().password, record.bridgePassword)
    assert.equal(apps.body().imap.host, '127.0.0.1')
    assert.equal(apps.body().imap.security, 'None (this computer only)')
  })
})
