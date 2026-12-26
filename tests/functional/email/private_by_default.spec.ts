import { test } from '@japa/runner'
import MailAccount from '#models/mail/mail_account'
import MailOAuthService, { NotConnectedError } from '#services/mail/mail_oauth_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { Phone } from '#tests/mail_phone'

const CHOOSE = 'E_MAIL_NOT_CHOSEN'

test.group('Mailboxes are Private unless someone picks Always on', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  const google = (email: string, alwaysOn: boolean) => ({
    provider: 'google' as const,
    email,
    name: null,
    refreshToken: 'refresh',
    accessToken: 'access',
    expiresIn: 3000,
    alwaysOn,
  })

  test('no way of adding one makes it Always on without that being picked', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    cleanup(overrideConfig('email.proton', { ...ProtonBridgeService.config, enabled: true }))
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const ask = (path: string, body: object) =>
      call(client, user, null, 'post', `/api/mail/${path}`, body)
    const imap = {
      emailAddress: 'ada@example.com',
      imapHost: 'imap.example.com',
      imapPassword: 'x',
    }
    const ways: [string, object][] = [
      ['accounts', imap],
      // What an app says that knows of one choice only, or got it wrong.
      ['accounts', { ...imap, encrypted: true }],
      ['accounts', { ...imap, fetchedBy: 'server' }],
      ['accounts', { ...imap, alwaysOn: 'false' }],
      ['oauth/google/start', { client: 'web' }],
      ['oauth/google/start', { client: 'web', encrypted: true }],
      ['proton/login', { username: 'ada', password: 'x' }],
    ]

    // Before there are any keys, and after: the same.
    for (const keys of [false, true]) {
      if (keys) {
        const phone = await Phone.create(client, user)
        await phone.turnOn(client)
      }
      for (const [path, body] of ways) {
        const refused = await ask(path, body)
        refused.assertStatus(409)
        assert.equal(refused.body().code, CHOOSE, `${path} ${JSON.stringify(body)}`)
      }
      await assert.rejects(
        () => MailOAuthService.save(user.id, google('ada@gmail.com', false)),
        NotConnectedError
      )
      if (keys) continue
      // Private takes keys first. It isn't made anything else meanwhile.
      const early = await ask('accounts', { ...imap, fetchedBy: 'devices' })
      early.assertStatus(409)
      assert.equal(early.body().code, 'E_MAIL_NOT_ENCRYPTED')
    }
    assert.lengthOf(await MailAccount.query().where('userId', user.id), 0)

    // Private: whatever was typed for the server, it keeps none of it.
    const made = await ask('accounts', { ...imap, fetchedBy: 'devices' })
    made.assertStatus(201)
    const [account] = await MailAccount.query().where('userId', user.id)
    assert.equal(account.fetchedBy, 'devices')
    assert.isNull(account.imapHost)
    assert.isNull(account.imapPassword)

    // And picked, it is.
    const picked = await ask('accounts', {
      ...imap,
      emailAddress: 'second@example.com',
      alwaysOn: true,
    })
    picked.assertStatus(201)
    assert.equal(picked.body().account.fetchedBy, 'server')
    const start = await ask('oauth/google/start', { client: 'web', alwaysOn: true })
    start.assertStatus(200)
  })

  test('signing in again to one that’s Always on changes no other', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('email.oauth.google', { clientId: 'client-id', clientSecret: 'secret' }))
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await MailOAuthService.save(user.id, google('on@gmail.com', true))
    await call(client, user, null, 'post', '/api/mail/accounts', {
      emailAddress: 'private@gmail.com',
      provider: 'google',
      fetchedBy: 'devices',
    })
    const start = await call(client, user, null, 'post', '/api/mail/oauth/google/start', {
      client: 'web',
    })
    start.assertStatus(200)
    await MailOAuthService.save(user.id, google('on@gmail.com', false))
    // They sign in at Google as someone else than the button was for.
    for (const other of ['private@gmail.com', 'new@gmail.com']) {
      await assert.rejects(
        () => MailOAuthService.save(user.id, google(other, false)),
        NotConnectedError
      )
    }
    const accounts = await MailAccount.query().where('userId', user.id).orderBy('emailAddress')
    assert.deepEqual(
      accounts.map(({ emailAddress, fetchedBy }) => [emailAddress, fetchedBy]),
      [
        ['on@gmail.com', 'server'],
        ['private@gmail.com', 'devices'],
      ]
    )
    assert.isNull(accounts[1].oauthRefreshToken)
  })
})
