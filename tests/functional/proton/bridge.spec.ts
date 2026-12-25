import net from 'node:net'
import { test } from '@japa/runner'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { simpleParser } from 'mailparser'
import { ProtonBridge, type AccountRecord } from '#proton/bridge'
import type { AccountSecrets, AccountState } from '#proton/account'
import { BRIDGE_VERSION, ProtonApiError, protonPlatform } from '#proton/api'
import { ProtonLogin } from '#proton/login'
import { FakeProton } from '#tests/proton_fake'

/** Keeps what the bridge saves, as the server's database or the desktop's file would. */
class MemoryVault {
  secrets = new Map<string, AccountSecrets>()
  states = new Map<string, AccountState>()
  async saveSecrets(id: string, secrets: AccountSecrets) {
    this.secrets.set(id, structuredClone(secrets))
  }
  async saveState(id: string, state: AccountState) {
    this.states.set(id, structuredClone(state))
  }
}

const print = (entry: { msg?: string; src?: string; data?: unknown }) =>
  console.log(entry.src ?? '', entry.msg ?? '', entry.data ? String(entry.data).slice(0, 200) : '')
const debugLogger = { debug: print, info: print, warn: print, error: print }

async function setUp(options: ConstructorParameters<typeof FakeProton>[0] = {}) {
  const proton = await new FakeProton(options).start()
  await proton.deliver({ subject: 'Hello Ada', body: 'Plain hello', labels: ['0'] })
  await proton.deliver({
    subject: 'With a file',
    body: '<p>See <img src="cid:dot.png"> attached</p>',
    html: true,
    labels: ['0', 'label-important'],
    attachments: [
      { name: 'notes.txt', type: 'text/plain', data: Buffer.from('attachment body ✓') },
      { name: 'dot.png', type: 'image/png', data: Buffer.from([137, 80, 78, 71]), inline: true },
    ],
  })
  await proton.deliver({ subject: 'Work stuff', body: 'Quarterly', labels: ['folder-work'] })

  const login = new ProtonLogin({ baseUrl: proton.url })
  let step = await login.start(proton.username, proton.password)
  if (step === 'totp') step = await login.totp(options.totp!)
  const vault = new MemoryVault()
  const bridge = new ProtonBridge({
    vault,
    api: { baseUrl: proton.url },
    imap: { host: '127.0.0.1', port: 0 },
    smtp: { host: '127.0.0.1', port: 0 },
    pollMs: 60_000,
  })
  await bridge.listen()
  const record: AccountRecord = ProtonBridge.recordFromLogin('acct-1', login.result!)
  bridge.add(record)
  await bridge.ready('acct-1')

  const imap = new ImapFlow({
    host: '127.0.0.1',
    port: bridge.imapPort!,
    secure: false,
    auth: { user: proton.email, pass: record.bridgePassword },
    // PROTON_IMAP_DEBUG=1 prints the IMAP conversation.
    logger: process.env.PROTON_IMAP_DEBUG ? debugLogger : false,
  })
  await imap.connect()
  return { proton, bridge, record, vault, imap, account: bridge.account('acct-1')! }
}

test.group('Proton bridge', () => {
  test('signs in with SRP, lists labels as mailboxes and serves messages as RFC822', async ({
    assert,
    cleanup,
  }) => {
    const { proton, bridge, imap, vault } = await setUp()
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })

    // The real system it runs on, then Proton's bridge product and release.
    assert.deepEqual([...proton.appVersions], [`${protonPlatform()}-bridge@${BRIDGE_VERSION}`])
    assert.equal(protonPlatform('darwin'), 'macos')
    assert.equal(protonPlatform('win32'), 'windows')
    assert.equal(protonPlatform('linux'), 'linux')
    // No password is kept: only the session and the key passphrase.
    assert.notInclude(JSON.stringify([...vault.secrets.values()]), proton.password)

    const list = await imap.list()
    const names = list.map((m) => m.path)
    for (const name of [
      'INBOX',
      'Drafts',
      'Sent',
      'Archive',
      'Trash',
      'Spam',
      'All Mail',
      'Folders/Work',
      'Labels/Important',
    ]) {
      assert.include(names, name)
    }
    assert.equal(list.find((m) => m.path === 'Sent')!.specialUse, '\\Sent')

    const lock = await imap.getMailboxLock('INBOX')
    try {
      assert.equal(imap.mailbox && imap.mailbox.exists, 2)
      const messages = []
      for await (const item of imap.fetch('1:*', {
        uid: true,
        flags: true,
        source: true,
        size: true,
        envelope: true,
        bodyStructure: true,
      })) {
        messages.push(item)
      }
      assert.lengthOf(messages, 2)
      const plain = await simpleParser(messages[0].source!)
      assert.equal(plain.subject, 'Hello Ada')
      assert.equal(plain.text?.trim(), 'Plain hello')
      assert.equal(messages[0].size, messages[0].source!.length)
      assert.isFalse(messages[0].flags!.has('\\Seen'))
      assert.equal(messages[0].envelope!.subject, 'Hello Ada')

      const withFile = await simpleParser(messages[1].source!)
      assert.include(withFile.html || '', 'attached')
      const notes = withFile.attachments.find((a) => a.filename === 'notes.txt')!
      assert.equal(notes.content.toString('utf8'), 'attachment body ✓')
      assert.equal(withFile.attachments.find((a) => a.filename === 'dot.png')!.cid, 'dot.png')
      assert.equal(messages[1].bodyStructure!.type, 'multipart/mixed')

      // Partial sections, as clients use for previews.
      const header = await imap.fetchOne(String(messages[0].seq), { headers: ['subject'] })
      assert.include(header && header.headers!.toString(), 'Subject: Hello Ada')
    } finally {
      lock.release()
    }

    const work = (await imap.status('Folders/Work', { messages: true, unseen: true })) as {
      messages?: number
      unseen?: number
    }
    assert.equal(work.messages, 1)
    assert.equal(work.unseen, 1)
  }).timeout(60_000)

  test('flags, moves, deletes and appends reach Proton', async ({ assert, cleanup }) => {
    const { proton, bridge, imap, account } = await setUp()
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })
    const byLabel = (label: string) =>
      [...proton.messages.values()].filter((m) => m.LabelIDs.includes(label))

    let lock = await imap.getMailboxLock('INBOX')
    try {
      const [first] = (await imap.search({ subject: 'Hello Ada' }, { uid: true })) || []
      await imap.messageFlagsAdd(String(first), ['\\Seen', '\\Flagged', '$MailFlagBit1'], {
        uid: true,
      })
      const hello = [...proton.messages.values()].find((m) => m.Subject === 'Hello Ada')!
      assert.equal(hello.Unread, 0)
      assert.include(hello.LabelIDs, '10')
      const fetched = await imap.fetchOne(String(first), { flags: true }, { uid: true })
      assert.isTrue(fetched && fetched.flags!.has('$MailFlagBit1'))

      await imap.messageMove(String(first), 'Archive', { uid: true })
      assert.include(hello.LabelIDs, '6')
      assert.notInclude(hello.LabelIDs, '0')
      assert.equal(imap.mailbox && imap.mailbox.exists, 1)
    } finally {
      lock.release()
    }

    // Deleting from the Inbox moves to Trash; deleting from Trash is for good.
    lock = await imap.getMailboxLock('INBOX')
    try {
      await imap.messageDelete('1:*')
    } finally {
      lock.release()
    }
    assert.lengthOf(byLabel('3'), 1)
    lock = await imap.getMailboxLock('Trash')
    try {
      assert.equal(imap.mailbox && imap.mailbox.exists, 1)
      await imap.messageDelete('1:*')
    } finally {
      lock.release()
    }
    assert.lengthOf(byLabel('3'), 0)

    // A draft saved by the client is imported, and reads back the same.
    const raw =
      'From: Ada <ada@proton.me>\r\nTo: grace@example.com\r\nSubject: Draft ✎\r\nMessage-Id: <draft-1@proton.me>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nUnfinished thought\r\n'
    const appended = await imap.append('Drafts', raw, ['\\Draft', '\\Seen'])
    assert.isAbove(Number(appended && appended.uid), 0)
    assert.lengthOf(
      byLabel('8').filter((m) => m.ID.startsWith('imported-')),
      1
    )
    lock = await imap.getMailboxLock('Drafts')
    try {
      const draft = (await imap.fetchOne('*', { source: true, flags: true })) || null
      const parsed = await simpleParser(draft!.source!)
      assert.equal(parsed.subject, 'Draft ✎')
      assert.equal(parsed.text?.trim(), 'Unfinished thought')
      assert.isTrue(draft && draft.flags!.has('\\Draft'))
    } finally {
      lock.release()
    }

    // New folders become Proton folders.
    await imap.mailboxCreate('Folders/Receipts')
    assert.isTrue([...proton.labels.values()].some((l) => l.Name === 'Receipts' && l.Type === 3))
    void account
  }).timeout(60_000)

  test('new mail arrives through IDLE, and refreshed tokens are saved', async ({
    assert,
    cleanup,
  }) => {
    const { proton, bridge, imap, account, vault } = await setUp()
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })
    const lock = await imap.getMailboxLock('INBOX')
    try {
      const exists = new Promise<number>((resolve) =>
        imap.once('exists', (data) => resolve(data.count))
      )
      void imap.idle()
      await new Promise((resolve) => setTimeout(resolve, 200))
      await proton.deliver({ subject: 'Fresh', body: 'Just now', labels: ['0'] })
      proton.expireTokens = true
      const before = vault.secrets.get('acct-1')?.auth.AccessToken
      await account.poll()
      assert.equal(await exists, 3)
      assert.notEqual(vault.secrets.get('acct-1')!.auth.AccessToken, before)
    } finally {
      lock.release()
    }
  }).timeout(60_000)

  test('sends through SMTP: end-to-end to Proton users, normal mail to others', async ({
    assert,
    cleanup,
  }) => {
    const { proton, bridge, imap, record } = await setUp()
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })
    const transport = nodemailer.createTransport({
      host: '127.0.0.1',
      port: bridge.smtpPort!,
      secure: false,
      ignoreTLS: true,
      auth: { user: proton.email, pass: record.bridgePassword },
    })
    await transport.sendMail({
      from: 'Ada <ada@proton.me>',
      to: 'grace@proton.me',
      cc: 'bob@example.com',
      bcc: 'hidden@example.com',
      subject: 'Plans',
      text: 'See you at noon',
      html: '<p>See you at <b>noon</b></p>',
      messageId: '<plans-1@proton.me>',
      attachments: [{ filename: 'map.txt', content: 'turn left' }],
    })
    const byRecipient = Object.fromEntries(proton.sent.map((p) => [p.to, p]))
    assert.sameMembers(Object.keys(byRecipient), [
      'grace@proton.me',
      'bob@example.com',
      'hidden@example.com',
    ])
    assert.equal(byRecipient['grace@proton.me'].type, 1)
    assert.equal(byRecipient['bob@example.com'].type, 4)
    for (const pkg of proton.sent) {
      assert.include(pkg.body, '<b>noon</b>')
      assert.equal(pkg.attachments[0].data.toString(), 'turn left')
    }

    // The client's copy to Sent doesn't make a second message.
    const before = proton.messages.size
    await imap.append(
      'Sent',
      'From: ada@proton.me\r\nMessage-Id: <plans-1@proton.me>\r\nSubject: Plans\r\n\r\nSee you\r\n',
      ['\\Seen']
    )
    assert.equal(proton.messages.size, before)

    // Someone else's address is refused.
    await assert.rejects(() =>
      transport.sendMail({ from: 'eve@proton.me', to: 'grace@proton.me', subject: 'x', text: 'x' })
    )
  }).timeout(60_000)

  test('refuses wrong bridge passwords and reports Proton refusing the app', async ({
    assert,
    cleanup,
  }) => {
    const { proton, bridge, imap } = await setUp({ totp: '123456' })
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })
    const wrong = new ImapFlow({
      host: '127.0.0.1',
      port: bridge.imapPort!,
      secure: false,
      auth: { user: proton.email, pass: proton.password },
      logger: false,
    })
    await assert.rejects(() => wrong.connect())

    const refusing = await new FakeProton({ refuseAppVersion: 5003 }).start()
    cleanup(() => refusing.stop())
    const login = new ProtonLogin({ baseUrl: refusing.url })
    try {
      await login.start('ada', 'correct horse')
      assert.fail('should refuse')
    } catch (error) {
      assert.instanceOf(error, ProtonApiError)
      assert.include((error as ProtonApiError).plain, 'needs an update')
    }
  }).timeout(60_000)

  test('asks for Proton’s human check, then signs in with its token', async ({
    assert,
    cleanup,
  }) => {
    const proton = await new FakeProton({ humanVerification: true, totp: '123456' }).start()
    cleanup(() => proton.stop())
    const login = new ProtonLogin({ baseUrl: proton.url })

    assert.equal(await login.start('ada', 'correct horse'), 'human-verification')
    const token = proton.verificationToken!
    assert.equal(
      login.verifyUrl,
      `https://verify.proton.me/?methods=captcha&token=${encodeURIComponent(token)}`
    )

    // Continuing before the check is done: still the check, nothing signed in.
    assert.equal(await login.humanVerified(), 'human-verification')
    assert.isNull(login.result)

    proton.solveHumanVerification()
    assert.equal(await login.humanVerified(), 'totp')
    assert.isNull(login.verifyUrl)
    assert.equal(await login.totp('123456'), 'done')
    assert.equal(login.result?.email, proton.email)
  }).timeout(60_000)

  test('says so when Proton offers no CAPTCHA for its check', async ({ assert, cleanup }) => {
    const proton = await new FakeProton({
      humanVerification: true,
      humanVerificationMethods: ['email', 'sms'],
    }).start()
    cleanup(() => proton.stop())
    const login = new ProtonLogin({ baseUrl: proton.url })
    try {
      await login.start('ada', 'correct horse')
      assert.fail('should refuse')
    } catch (error) {
      assert.include((error as Error).message, 'email or text message')
    }
  }).timeout(60_000)

  test('before login, large literals are refused and dropped, not kept', async ({
    assert,
    cleanup,
  }) => {
    const { proton, bridge, imap } = await setUp()
    cleanup(async () => {
      await imap.logout().catch(() => undefined)
      await bridge.stop()
      await proton.stop()
    })
    const socket = net.connect(bridge.imapPort!, '127.0.0.1')
    cleanup(() => {
      socket.destroy()
    })
    let received = ''
    socket.on('data', (chunk) => (received += chunk.toString()))
    const until = async (text: string) => {
      for (let i = 0; i < 100 && !received.includes(text); i++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return received.includes(text)
    }
    await until('* OK')
    // Waits for "+": refused at once, nothing to read.
    socket.write('a1 LOGIN {9000000}\r\n')
    assert.isTrue(await until('a1 NO [TOOBIG]'))
    // LITERAL+ sends it anyway: read and dropped, and the session goes on.
    socket.write(`a2 LOGIN {20000+}\r\n${'x'.repeat(20000)} y\r\na3 NOOP\r\n`)
    assert.isTrue(await until('a2 NO [TOOBIG]'))
    assert.isTrue(await until('a3 OK'))
    assert.notInclude(received, 'a1 OK')
  }).timeout(60_000)
})
