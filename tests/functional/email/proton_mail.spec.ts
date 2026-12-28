import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ApiClient } from '@japa/api-client'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { DateTime } from 'luxon'
import CustomFolder from '#models/mail/custom_folder'
import Label from '#models/mail/label'
import MailAccount from '#models/mail/mail_account'
import MailAccountFolder from '#models/mail/mail_account_folder'
import Message from '#models/mail/message'
import { sqlTime } from '#services/database'
import { labelIdsOf } from '#services/mail/labels'
import Rule from '#models/mail/rule'
import type User from '#models/user'
import AccountService from '#services/account_service'
import { withImap } from '#services/mail/imap_connection'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import MailSyncService from '#services/mail/mail_sync_service'
import { drainBackground } from '#services/mail/background'
import { bridgeKeys } from '#services/mail/proton_mail/bridge_keys'
import BridgeProcess from '#services/mail/proton_mail/bridge_process'
import { readMessage } from '#services/mail/proton_mail/grpc'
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
    assert.include(wrong.body().error, 'Wrong user name or password')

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

  test('a wrong password after the check is said, and trying again needs no new check', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const first = await begin(client, ada, 'hedy', 'a typo')
    assert.equal(first.body().step, 'human-verification')
    writeFileSync(data('checked'), '')
    const path = `/${first.body().loginId}`
    const wrong = await ask(client, ada, path, { humanVerified: true })
    wrong.assertStatus(422)
    assert.include(wrong.body().error, 'Wrong user name or password')
    assert.isTrue(wrong.body().over)
    const again = await begin(client, ada, 'hedy')
    assert.equal(again.body().step, 'done')
  })

  test('an account called something else at Proton keeps the address that was typed', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const typed = await begin(client, ada, 'Marie@pm.me', 'marie password')
    assert.equal(typed.body().account.emailAddress, 'marie@pm.me')
    const account = await MailAccount.findOrFail(typed.body().account.id)
    const { error } = await MailSyncService.sync(account)
    assert.isNull(error)
    // Signed in to again by its name: still the same one.
    await signedOut(account)
    const again = await begin(client, ada, 'marie')
    assert.deepInclude(again.body().account, { id: account.id, emailAddress: 'marie@pm.me' })
  })

  /** Bridge fills the mailbox newest first: numbers go up as mail gets older. */
  const inBox = (account: MailAccount, subject: string, date: Date) =>
    withImap(account, (imap) =>
      imap.append(
        'INBOX',
        [
          ...['From: Someone <someone@example.org>', `To: ${account.emailAddress}`],
          ...[`Subject: ${subject}`, `Date: ${date.toUTCString()}`],
          ...[`Message-ID: <${subject.replaceAll(' ', '-')}@example.org>`, '', 'Hello'],
        ].join('\r\n'),
        [],
        date
      )
    )
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000)
  const subjects = async (account: MailAccount) => {
    const kept = await Message.query().where('mailAccountId', account.id).orderBy('date', 'desc')
    return kept.map((message) => message.subject)
  }

  test('of a mailbox Bridge fills from the newest back, the newest are kept, and old mail isn’t new', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada)
    await account.merge({ keepCount: 4 }).save()
    // To see what's taken for new: only that goes through the rules.
    await Rule.create({
      ...{ userId: ada.id, name: 'Star', enabled: true, position: 1, match: 'all' },
      conditions: [{ field: 'from', op: 'contains', value: 'someone' }],
      actions: [{ type: 'star' }],
      stopProcessing: false,
    })
    for (const hours of [2, 3]) await inBox(account, `Old ${hours}`, hoursAgo(hours))
    const sync = async () => {
      await MailSyncService.sync(account)
      await drainBackground()
      await account.refresh()
      return subjects(account)
    }
    assert.deepEqual(await sync(), ['Welcome', 'Old 2', 'Old 3'])

    // Bridge goes on, and something new comes in between.
    await inBox(account, 'Old 4', hoursAgo(4))
    await inBox(account, 'Fresh', new Date())
    for (const hours of [5, 6, 7]) await inBox(account, `Old ${hours}`, hoursAgo(hours))
    const now = await sync()
    assert.sameMembers(now, ['Fresh', 'Welcome', 'Old 2', 'Old 3'])
    assert.sameMembers(await sync(), now)

    // Only that one went through the rules.
    const starred = await Message.query().where('userId', ada.id).where('isStarred', true)
    assert.deepEqual(
      starred.map((message) => message.subject),
      ['Fresh']
    )

    // Kept more: on from where it was, in order.
    await account.merge({ keepCount: 6 }).save()
    assert.sameMembers(await sync(), [...now, 'Old 4', 'Old 5'])
    // Read elsewhere: that's seen for the newest too, whose numbers are the lowest.
    await withImap(account, async (imap) => {
      await imap.mailboxOpen('INBOX')
      await imap.messageFlagsAdd('1:2', ['\\Seen'], { uid: true })
    })
    await sync()
    const read = await Message.query().where('userId', ada.id).where('isRead', true)
    assert.sameMembers(
      read.map((message) => message.subject),
      ['Welcome', 'Old 2']
    )
  })

  test('once Bridge has the whole mailbox, a message moved there comes in like new mail', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada, 'grace')
    const rule = await Rule.create({
      ...{ userId: ada.id, name: 'Star', enabled: true, position: 1, match: 'all' },
      conditions: [{ field: 'from', op: 'contains', value: 'someone' }],
      actions: [{ type: 'star' }],
      stopProcessing: false,
    })
    const { child } = (ProtonMail as unknown as { bridge: { child: any } }).bridge
    writeFileSync(data('bringing'), 'grace done')
    child.kill('SIGUSR1')
    await sleep(300)
    await MailSyncService.settled(account.id)
    await drainBackground()
    await account.refresh()
    assert.isNull(account.bridgeSince)

    // Moved in Proton: a new number, and the date it always had.
    await inBox(account, 'Moved', hoursAgo(24 * 400))
    await MailSyncService.sync(account)
    // The rules run in the background: they only do for new mail.
    await drainBackground()
    const moved = await Message.query().where('mailAccountId', account.id).where('subject', 'Moved')
    assert.lengthOf(moved, 1)
    // History goes through no rules; this went through them.
    assert.equal(moved[0].filteredByRuleId, rule.id)
  })

  test('Proton’s folders are folders of your own, and its labels are labels, both ways', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada)
    const sync = async () => {
      await MailSyncService.sync(account)
      await MailSyncService.settled(account.id)
      await drainBackground()
    }
    // What an earlier Chatter made of them: folders named "Folders/…" and "Labels/…".
    const old = await CustomFolder.create({ userId: ada.id, name: 'Folders/Old' })
    await MailAccountFolder.create({
      ...{ mailAccountId: account.id, folder: 'custom', path: 'Folders/Old' },
      customFolderId: old.id,
    })
    const oldLabel = await CustomFolder.create({ userId: ada.id, name: 'Labels/Receipts' })
    await MailAccountFolder.create({
      ...{ mailAccountId: account.id, folder: 'custom', path: 'Labels/Receipts' },
      customFolderId: oldLabel.id,
    })
    await Message.create({
      ...{ userId: ada.id, folder: 'custom', customFolderId: oldLabel.id, source: 'imap' },
      ...{ mailAccountId: account.id, imapPath: 'Labels/Receipts', imapUid: 1, subject: 'Copy' },
      ...{ textBody: '', snippet: '', to: [], cc: [], bcc: [], replyTo: [], isRead: false },
      date: DateTime.now(),
    })

    // As Bridge shows them: a folder, and a label on the welcome message, which is in the Inbox.
    const welcome = [
      ...['From: Proton <hello@proton.example>', 'To: you@proton.me', 'Subject: Welcome'],
      ...['Message-ID: <welcome@proton.example>', '', 'Hello'],
    ].join('\r\n')
    await withImap(account, async (imap) => {
      await imap.mailboxCreate('Folders/Work')
      await imap.append(
        'Folders/Work',
        ['Subject: Work note', 'Message-ID: <work@example.org>', '', 'Hi'].join('\r\n')
      )
      await imap.mailboxCreate('Labels/Receipts')
      await imap.append('Labels/Receipts', welcome)
    })
    await sync()

    const folders = await CustomFolder.query().where('userId', ada.id).orderBy('name')
    assert.deepEqual(
      folders.map(({ name }) => name),
      ['Old', 'Work']
    )
    const work = await Message.findByOrFail('subject', 'Work note')
    assert.equal(work.customFolderId, folders[1].id)
    // The label's copies aren't messages of their own: the Inbox's has the label.
    assert.isNull(await Message.findBy('imapPath', 'Labels/Receipts'))
    const hello = await Message.query().where('userId', ada.id).where('subject', 'Welcome')
    assert.lengthOf(hello, 1)
    const receipts = await Label.findByOrFail('name', 'Receipts')
    assert.deepEqual(await labelIdsOf(hello[0]), [receipts.id])

    // Taken off at Proton: off here (once nothing changed it here just now).
    await withImap(account, async (imap) => {
      const lock = await imap.getMailboxLock('Labels/Receipts')
      await imap.messageDelete('1:*').finally(() => lock.release())
    })
    await Message.query()
      .where('id', hello[0].id)
      .update({ updatedAt: sqlTime(DateTime.now().minus({ hours: 1 })) })
    await sync()
    assert.deepEqual(await labelIdsOf(hello[0]), [])

    // Put on in Chatter: on at Proton; taken off, renamed and deleted the same.
    const inLabel = (path: string) =>
      withImap(account, async (imap) => {
        const boxes = await imap.list()
        if (!boxes.some((box) => box.path === path)) return null
        const ids: string[] = []
        const lock = await imap.getMailboxLock(path)
        try {
          if (imap.mailbox && imap.mailbox.exists) {
            for await (const item of imap.fetch('1:*', { envelope: true })) {
              ids.push(item.envelope!.messageId!)
            }
          }
        } finally {
          lock.release()
        }
        return ids
      })
    const urgent = await call(client, ada, null, 'post', '/api/mail/labels', {
      name: 'Urgent',
      color: 'red',
    })
    const urgentId = urgent.body().label.id
    const labelled = `/api/mail/messages/${hello[0].id}/labels`
    const put = await call(client, ada, null, 'put', labelled, { labelIds: [urgentId] })
    put.assertStatus(200)
    await drainBackground()
    assert.deepEqual(await inLabel('Labels/Urgent'), ['<welcome@proton.example>'])
    const off = await call(client, ada, null, 'put', labelled, { labelIds: [] })
    off.assertStatus(200)
    await drainBackground()
    assert.deepEqual(await inLabel('Labels/Urgent'), [])

    await call(client, ada, null, 'put', `/api/mail/labels/${urgentId}`, {
      name: 'Soon',
      color: 'red',
    })
    await drainBackground()
    assert.isNull(await inLabel('Labels/Urgent'))
    assert.deepEqual(await inLabel('Labels/Soon'), [])
    await call(client, ada, null, 'delete', `/api/mail/labels/${urgentId}`)
    await drainBackground()
    assert.isNull(await inLabel('Labels/Soon'))
  })

  test('says how far Bridge is with the mailbox, and being slow then is no error', async ({
    client,
    assert,
  }) => {
    const { ada, grace } = await people()
    const account = await connected(client, ada, 'ada')
    const { child } = (ProtonMail as unknown as { bridge: { child: any } }).bridge
    const bringing = async (what: string) => {
      writeFileSync(data('bringing'), what)
      child.kill('SIGUSR1')
      await sleep(300)
      const list = await call(client, ada, null, 'get', '/api/mail/accounts')
      return list.body().accounts[0]
    }
    const shown = await bringing('ada 0.254 4290200')
    assert.deepInclude(shown, { backfilling: true, lastSyncError: null })
    assert.deepEqual(shown.bringingIn, { percent: 25, minutesLeft: 72 })
    // What was there came along without anyone asking.
    await MailSyncService.settled(account.id)
    await drainBackground()
    assert.deepEqual(await subjects(account), ['Welcome'])

    // Meanwhile others sign in as usual.
    await connected(client, grace, 'grace')
    const busy = new Error('Command timed out')
    const problem = (MailSyncService as any).problem.bind(MailSyncService)
    assert.isNull(problem(busy, account))
    assert.include(problem(Object.assign(busy, { authenticationFailed: true }), account), 'again')

    const done = await bringing('ada done')
    await MailSyncService.settled(account.id)
    assert.isNull(done.bringingIn)
    assert.include(problem(new Error('Command timed out'), account), 'had a problem')
  })

  test('two processes never run two Bridges in one folder: the second takes over', async ({
    client,
    assert,
    cleanup,
  }) => {
    const { ada } = await people()
    const account = await connected(client, ada, 'ada')
    const second = new BridgeProcess({
      program: app.makePath('tests/fake_bridge.mjs'),
      folder: ProtonMail.folder,
      passphrase: '',
      keys: () => ({ vars: {}, unlock: async () => {}, lock: async () => {} }),
      log: () => {},
    })
    cleanup(() => second.stop())
    second.start()
    await sleep(500)
    assert.isFalse(second.up)
    const { error } = await MailSyncService.sync(account)
    assert.isNull(error)

    // The first goes, as in a deploy: accounts come back with no new sign-in.
    await ProtonMail.stop()
    await second.untilUp(15_000)
    const after = await MailSyncService.sync(account)
    assert.isNull(after.error)
  }).skip(process.platform !== 'linux', 'only on Linux')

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

  test('whoever waited goes next, not whoever had the last turn', async ({ client, assert }) => {
    const { ada, grace } = await people()
    const first = await begin(client, ada, 'ada')
    first.assertStatus(200)
    const waits = await begin(client, grace, 'grace')
    waits.assertStatus(422)
    await call(client, ada, null, 'delete', `/api/mail/proton-mail/sign-in/${first.body().loginId}`)
    // Free, but Grace was waiting.
    const again = await begin(client, ada, 'ada')
    again.assertStatus(422)
    assert.include(again.body().error, 'Someone else is connecting')
    const theirs = await begin(client, grace, 'grace')
    assert.equal(theirs.body().account.emailAddress, 'grace@proton.me')
    const now = await begin(client, ada, 'ada')
    now.assertStatus(200)
  })

  test('their own account, already in Bridge, is theirs after Proton’s check too', async ({
    client,
    assert,
  }) => {
    const { ada } = await people()
    writeFileSync(data('checked'), '')
    const first = await begin(client, ada, 'hedy')
    const account = first.body().account
    assert.equal(account.emailAddress, 'hedy@proton.me')
    // Proton asks for its check again: Bridge only says it has the account after.
    rmSync(data('checked'))
    const check = await begin(client, ada, 'hedy')
    assert.equal(check.body().step, 'human-verification')
    writeFileSync(data('checked'), '')
    const done = await ask(client, ada, `/${check.body().loginId}`, { humanVerified: true })
    done.assertStatus(200)
    assert.deepInclude(done.body().account, { id: account.id })
    assert.lengthOf(await MailAccount.all(), 1)
  })

  test('a name Bridge doesn’t know it by says nothing about whose it is', async ({
    client,
    assert,
  }) => {
    const { ada, grace } = await people()
    await connected(client, ada, 'ada')
    const other = await begin(client, grace, 'ada@example.org', 'ada password')
    other.assertStatus(422)
    assert.include(other.body().error, 'Sign in with its Proton user name')
    assert.notInclude(other.body().error, 'someone else')
  })

  test('an account removed during someone’s sign-in leaves Bridge once that ends', async ({
    client,
    assert,
  }) => {
    const { ada, grace } = await people()
    await connected(client, ada, 'ada')
    const started = await begin(client, grace, 'linus')
    assert.equal(started.body().step, 'totp')
    await AccountService.delete(ada)
    await (ProtonMail as unknown as { tidying: Promise<void> }).tidying
    // Not while Grace signs in.
    assert.deepEqual(inBridge(), ['ada'])
    await call(
      client,
      grace,
      null,
      'delete',
      `/api/mail/proton-mail/sign-in/${started.body().loginId}`
    )
    await (ProtonMail as unknown as { tidying: Promise<void> }).tidying
    assert.deepEqual(inBridge(), [])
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

  test('a broken grpc-message from Bridge is read as it came, not thrown', ({ assert }) => {
    assert.equal(readMessage('Wrong%20password'), 'Wrong password')
    // Cut off inside "€".
    assert.equal(readMessage('Price%E2%82'), 'Price%E2%82')
  })

  test('a Proton name is the same with dots and at Proton’s other domains', ({ assert }) => {
    assert.isTrue(sameProtonName('Ada.Lovelace', 'adalovelace@proton.me'))
    assert.isTrue(sameProtonName('ada@pm.me', 'ada@protonmail.com'))
    assert.isFalse(sameProtonName('ada', 'ada2'))
    assert.isFalse(sameProtonName('ada@example.com', 'ada@proton.me'))
  })
})
