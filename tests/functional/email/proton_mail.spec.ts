import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import type User from '#models/user'
import AccountService from '#services/account_service'
import { withImap } from '#services/mail/imap_connection'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import MailSyncService from '#services/mail/mail_sync_service'
import { bridgeKeys } from '#services/mail/proton_mail/bridge_keys'
import ProtonMail, { sameProtonName } from '#services/mail/proton_mail/proton_mail_service'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'

/**
 * Proton Mail through Proton Mail Bridge on this server. The Bridge here is a
 * stand-in (tests/fake_bridge.mjs) that Chatter starts and talks to just like
 * Proton's own: no Proton account, and nothing leaves this machine.
 */
test.group('Email tab: Proton Mail through Proton Mail Bridge', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  /** Everything the stand-in keeps, and what it was asked. */
  let folder = ''
  const data = (name: string) => join(folder, 'shared', 'data', name)
  const calls = () =>
    existsSync(data('calls.log')) ? readFileSync(data('calls.log'), 'utf8').split('\n') : []
  const inBridge = () =>
    (JSON.parse(readFileSync(data('state.json'), 'utf8')).users as { name: string }[])
      .map((user) => user.name)
      .sort()

  group.each.setup(async () => {
    folder = mkdtempSync(join(tmpdir(), 'bridge-'))
    const restore = overrideConfig('email.protonMail', {
      bridge: app.makePath('tests/fake_bridge.mjs'),
      folder,
    })
    ProtonMail.keys = () => ({ vars: {}, unlock: async () => {}, lock: async () => {} })
    ProtonMail.start()
    await ProtonMail.untilUp(15_000)
    return async () => {
      await ProtonMail.stop()
      ProtonMail.keys = bridgeKeys
      restore()
      rmSync(folder, { recursive: true, force: true })
    }
  })

  const ask = (client: ApiClient, user: User, path = '', body: object = {}) =>
    call(client, user, null, 'post', `/api/mail/proton-mail/sign-in${path}`, body)
  const begin = (client: ApiClient, user: User, name: string, password = `${name} password`) =>
    ask(client, user, '', { username: name, password, alwaysOn: true })

  /** Someone who signs in with only a password. */
  async function connected(client: ApiClient, user: User, name = 'grace') {
    const reply = await begin(client, user, name)
    reply.assertStatus(200)
    if (reply.body().step === 'totp') {
      const done = await ask(client, user, `/${reply.body().loginId}`, { totp: '424242' })
      done.assertStatus(200)
      return MailAccount.findByOrFail('id', done.body().account.id)
    }
    return MailAccount.findByOrFail('id', reply.body().account.id)
  }

  const people = async () => {
    const ada = await person('ada@example.com', 'Ada Lovelace')
    const grace = await person('grace@example.com', 'Grace Hopper')
    await MailAccount.query().delete()
    return { ada, grace }
  }

  test('signs in a step at a time, then syncs and sends through Bridge', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const state = await call(client, ada, null, 'get', '/api/mail/state')
    assert.isTrue(state.body().mail.providers.protonMail)
    // Older apps would show their own form for it, which isn't served.
    assert.isFalse(state.body().mail.providers.proton)

    const wrong = await begin(client, ada, 'ada', 'nope')
    wrong.assertStatus(422)
    assert.deepInclude(wrong.body(), { over: true })
    assert.include(wrong.body().error, 'didn’t accept that user name or password')

    const first = await begin(client, ada, 'ada')
    assert.deepInclude(first.body(), { step: 'totp', account: null })
    const path = `/${first.body().loginId}`
    const typo = await ask(client, ada, path, { totp: '111 111' })
    typo.assertStatus(422)
    assert.deepInclude(typo.body(), { over: false })
    const done = await ask(client, ada, path, { totp: '424 242' })
    done.assertStatus(200)
    assert.deepInclude(done.body(), { step: 'done', loginId: null })
    const { account } = done.body()
    assert.deepInclude(account, {
      provider: 'proton',
      emailAddress: 'ada@proton.me',
      canFetch: true,
      canSend: true,
    })

    const row = await MailAccount.findOrFail(account.id)
    // What a page is told has neither Bridge's password nor where Bridge has it.
    assert.notInclude(JSON.stringify(done.body()), row.imapPassword!)
    assert.notInclude(JSON.stringify(done.body()), row.bridgeUserId!)

    const synced = await call(client, ada, null, 'post', `/api/mail/accounts/${row.id}/sync`)
    synced.assertStatus(200)
    const messages = await Message.query().where('userId', ada.id)
    // Once: "All Mail" is a view of the same mail.
    assert.deepEqual(
      messages.map(({ subject, folder: where }) => [subject, where]),
      [['Welcome', 'inbox']]
    )

    const to = [{ name: '', address: 'someone@example.com' }]
    await MailDeliveryService.relay(row, 'ada@proton.me', to, Buffer.from('Subject: Hi\r\n\r\nHi'))
    assert.include(calls(), 'sent ada@proton.me someone@example.com')
  })

  test('the password and code are kept nowhere, and Bridge gets nothing of Chatter’s', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada, 'ada')
    const rows = JSON.stringify(await MailAccount.query().pojo())
    assert.notInclude(rows, 'ada password')
    // Bridge's own password for it is only there encrypted.
    assert.notInclude(rows, account.imapPassword!)

    const env = JSON.parse(readFileSync(data('env.json'), 'utf8'))
    for (const name of ['APP_KEY', 'DB_DATABASE', 'SESSION_DRIVER', 'NODE_ENV']) {
      assert.notProperty(env, name)
    }
    // Updates are up to whoever runs the server, and Proton isn't told how it's used.
    assert.includeMembers(calls(), ['updates 0', 'no telemetry 1'])
    // The key of Bridge's certificate isn't left lying around.
    assert.notInclude(readdirSync(join(folder, 'shared', 'tmp')), 'certificate')
  })

  test('takes a second password, and Proton’s human check', async ({ client, assert }) => {
    const { ada } = await people()
    const linus = await begin(client, ada, 'linus')
    const path = `/${linus.body().loginId}`
    const second = await ask(client, ada, path, { totp: '424242' })
    assert.equal(second.body().step, 'mailbox-password')
    const wrong = await ask(client, ada, path, { mailboxPassword: 'x' })
    assert.deepInclude(wrong.body(), { over: false })
    const done = await ask(client, ada, path, { mailboxPassword: 'linus mailbox' })
    assert.equal(done.body().step, 'done')

    const hedy = await begin(client, ada, 'hedy')
    assert.equal(hedy.body().step, 'human-verification')
    assert.match(hedy.body().verifyUrl, /^https:\/\/verify\.proton\.me\//)
    const check = `/${hedy.body().loginId}`
    const notYet = await ask(client, ada, check, { humanVerified: true })
    assert.equal(notYet.body().step, 'human-verification')
    writeFileSync(data('checked'), '')
    const checked = await ask(client, ada, check, { humanVerified: true })
    assert.equal(checked.body().account.emailAddress, 'hedy@proton.me')
  })

  test('says plainly what an account can’t do', async ({ client, assert }) => {
    const { ada } = await people()
    const free = await begin(client, ada, 'freddy')
    assert.include(free.body().error, 'paid Proton Mail plan')
    const key = await begin(client, ada, 'rosalind')
    assert.include(key.body().error, 'security key')
    assert.lengthOf(await MailAccount.all(), 0)
  })

  test('people take turns, and nobody can go on with someone else’s sign-in', async ({
    client,
    assert,
  }) => {
    const { ada, grace } = await people()
    // At the same moment: one of them gets through.
    const both = await Promise.all([begin(client, ada, 'ada'), begin(client, grace, 'grace')])
    assert.deepEqual(both.map((reply) => reply.status()).sort(), [200, 422])
    const mine = both[0].status() === 200 ? both[0] : await begin(client, ada, 'ada')
    mine.assertStatus(200)

    const waits = await begin(client, grace, 'grace')
    waits.assertStatus(422)
    assert.include(waits.body().error, 'Someone else is connecting')
    const path = `/${mine.body().loginId}`
    const theirs = await ask(client, grace, path, { totp: '424242' })
    theirs.assertStatus(422)
    await call(client, grace, null, 'delete', `/api/mail/proton-mail/sign-in${path}`)

    // Still Ada's, until they leave it.
    const code = await ask(client, ada, path, { totp: '1' })
    assert.deepInclude(code.body(), { over: false })
    await call(client, ada, null, 'delete', `/api/mail/proton-mail/sign-in${path}`)
    const now = await begin(client, grace, 'grace')
    assert.equal(now.body().account.emailAddress, 'grace@proton.me')
    // Starting over is no other person's turn.
    const again = await begin(client, ada, 'ada')
    const afresh = await begin(client, ada, 'ada')
    afresh.assertStatus(200)
    const old = await ask(client, ada, `/${again.body().loginId}`, { totp: '424242' })
    old.assertStatus(422)
  })

  test('someone’s Proton account stays theirs, even with its password', async ({
    client,
    assert,
  }) => {
    const { ada, grace } = await people()
    const account = await connected(client, ada, 'ada')
    // Right password: but Bridge says it's in already, before asking for a code.
    const taken = await begin(client, grace, 'ada')
    taken.assertStatus(422)
    assert.include(taken.body().error, 'already connected to someone else')
    // Signed out at Proton, it asks for everything. Then it's still Ada's.
    await signedOut(account)
    const code = await begin(client, grace, 'ada')
    const refused = await ask(client, grace, `/${code.body().loginId}`, { totp: '424242' })
    refused.assertStatus(422)
    assert.include(calls(), 'sign out ada')
    assert.lengthOf(await MailAccount.query().where('userId', grace.id), 0)
    await account.refresh()
    assert.equal(account.userId, ada.id)

    // And one person's password for Bridge opens nothing of another's.
    const other = await connected(client, grace, 'grace')
    const crossed = new MailAccount().fill({
      ...{ provider: 'proton', bridgeUserId: other.bridgeUserId },
      ...{ emailAddress: other.emailAddress, imapPassword: account.imapPassword },
    })
    await assert.rejects(() => withImap(crossed, async () => {}))
  })

  /** Proton signs it out: Bridge keeps it, without a sign-in. */
  async function signedOut(account: MailAccount) {
    const { client } = (ProtonMail as unknown as { bridge: { client: any } }).bridge
    await client.signOutUser(account.bridgeUserId)
  }

  test('signed out at Proton, it says so, and signing in again goes on with it', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada, 'ada')
    await signedOut(account)
    const { error } = await MailSyncService.sync(account)
    assert.include(error, 'Sign in to Proton again')
    const again = await connected(client, ada, 'ada')
    assert.equal(again.id, account.id)
    assert.isNull(again.lastSyncError)
    const after = await MailSyncService.sync(again)
    assert.isNull(after.error)
    // Signed in and all: nothing to do, and it isn't added twice.
    const same = await begin(client, ada, 'ada')
    assert.equal(same.body().account.id, account.id)
    assert.lengthOf(await MailAccount.all(), 1)
  })

  test('removing one leaves the others as they were', async ({ client, assert }) => {
    const { ada, grace } = await people()
    const mine = await connected(client, ada, 'ada')
    const theirs = await connected(client, grace, 'grace')
    assert.deepEqual(inBridge(), ['ada', 'grace'])
    // Not for someone else to do.
    const no = await call(client, grace, null, 'delete', `/api/mail/accounts/${mine.id}`)
    no.assertStatus(404)
    const gone = await call(client, ada, null, 'delete', `/api/mail/accounts/${mine.id}`)
    gone.assertStatus(200)
    assert.deepEqual(inBridge(), ['grace'])
    const { error } = await MailSyncService.sync(theirs)
    assert.isNull(error)

    // With someone's Chatter account, theirs goes too.
    await AccountService.delete(grace)
    await ProtonMail.tidy()
    assert.deepEqual(inBridge(), [])
  })

  test('a crash or a restart takes nobody’s account along', async ({ client, assert }) => {
    const { ada, grace } = await people()
    const [mine, theirs] = [
      await connected(client, ada, 'ada'),
      await connected(client, grace, 'grace'),
    ]
    const started = await begin(client, ada, 'linus')
    const { child } = (ProtonMail as unknown as { bridge: { child: any } }).bridge
    child.kill('SIGUSR2')
    await sleep(200)
    const down = await MailSyncService.sync(mine)
    assert.include(down.error, 'isn’t running')
    const notNow = await begin(client, grace, 'grace')
    assert.include(notNow.body().error, 'isn’t running')

    await ProtonMail.untilUp(15_000)
    for (const account of [mine, theirs]) {
      const { error } = await MailSyncService.sync(account)
      assert.isNull(error)
    }
    // The sign-in that was under way is over, and doesn't hold anyone up.
    const lost = await ask(client, ada, `/${started.body().loginId}`, { totp: '424242' })
    lost.assertStatus(422)

    // Removed while it's off: it goes at the next start.
    await ProtonMail.stop()
    await call(client, ada, null, 'delete', `/api/mail/accounts/${mine.id}`)
    assert.deepEqual(inBridge(), ['ada', 'grace'])
    ProtonMail.start()
    await ProtonMail.untilUp(15_000)
    await ProtonMail.tidy()
    assert.deepEqual(inBridge(), ['grace'])
  }).timeout(60_000)

  test('only a Bridge with the right certificate gets anyone’s password', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada, 'ada')
    const file = join(folder, 'shared', 'address.json')
    const address = JSON.parse(readFileSync(file, 'utf8'))
    const { certificate } = await import('#tests/certificates')
    const { cert } = certificate({ name: '127.0.0.1', hosts: ['127.0.0.1'] })
    writeFileSync(file, JSON.stringify({ ...address, certificate: cert }))
    const { error } = await MailSyncService.sync(account)
    assert.include(error, 'had a problem')
    const to = [{ name: '', address: 'someone@example.com' }]
    await assert.rejects(() =>
      MailDeliveryService.relay(account, 'ada@proton.me', to, Buffer.from('Subject: Hi\r\n\r\nHi'))
    )
  })

  test('no new ones on a disk that’s nearly full, but those here go on', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { ada, grace } = await people()
    await connected(client, ada, 'ada')
    cleanup(overrideConfig('chatter.storage.minFreeBytes', Number.MAX_SAFE_INTEGER))
    const full = await begin(client, grace, 'grace')
    full.assertStatus(422)
    assert.include(full.body().error, 'no room')
    await connected(client, ada, 'ada')
  })

  test('it has to be picked, and isn’t there without a Bridge', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { ada } = await people()
    const typed = { username: 'ada', password: 'ada password' }
    const unpicked = await ask(client, ada, '', typed)
    unpicked.assertStatus(409)
    assert.equal(unpicked.body().code, 'E_MAIL_NOT_CHOSEN')
    const open = await ask(client, ada, '', { ...typed, alwaysOn: true, encrypted: true })
    assert.equal(open.body().code, 'E_MAIL_NOT_ENCRYPTED')
    assert.notInclude(calls(), 'login ada')

    cleanup(overrideConfig('email.protonMail', { bridge: null, folder }))
    const none = await ask(client, ada, '', { ...typed, alwaysOn: true })
    none.assertStatus(404)
    const state = await call(client, ada, null, 'get', '/api/mail/state')
    assert.isFalse(state.body().mail.providers.protonMail)
  })
})

const hasPass = () => {
  try {
    execFileSync('pass', ['version'], { stdio: 'ignore' })
    execFileSync('gpg', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test.group('Email tab: the keys of Proton Mail Bridge', () => {
  test('open with their passphrase, and only while Bridge starts', async ({ assert, cleanup }) => {
    const folder = mkdtempSync(join(tmpdir(), 'keys-'))
    cleanup(() => rmSync(folder, { recursive: true, force: true }))
    const env = { PATH: process.env.PATH, HOME: folder }
    const keys = bridgeKeys(folder, 'right', env)
    const read = () =>
      execFileSync('pass', ['show', 'chatter/check'], {
        env: { ...env, ...keys.vars },
        stdio: ['ignore', 'pipe', 'ignore'],
      }).toString()
    await keys.unlock()
    assert.equal(read().trim(), 'ok')
    await keys.lock()
    assert.throws(read)

    // The same ones at the next start, and not with another APP_KEY.
    await assert.rejects(() => bridgeKeys(folder, 'wrong', env).unlock(), /can’t be opened/)
    await keys.unlock()
    assert.equal(read().trim(), 'ok')
    await keys.lock()
  })
    .timeout(30_000)
    .skip(!hasPass(), 'needs the packages "pass" and "gnupg"')

  test('a Proton name is the same with dots and at Proton’s other domains', ({ assert }) => {
    assert.isTrue(sameProtonName('Ada.Lovelace', 'adalovelace@proton.me'))
    assert.isTrue(sameProtonName('ada@pm.me', 'ada@protonmail.com'))
    assert.isFalse(sameProtonName('ada', 'ada2'))
    assert.isFalse(sameProtonName('ada@example.com', 'ada@proton.me'))
  })
})
