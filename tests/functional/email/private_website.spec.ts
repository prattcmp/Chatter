import { test } from '@japa/runner'
import { randomBytes } from 'node:crypto'
import { GmailApi, GraphApi } from '#shared/mail/device/provider_api'
import { sendThrough, syncInbox } from '#shared/mail/device/website_sync'
import { dueFrom } from '#shared/mail/private/outbox'
import { nodeHost } from '#tests/device_host'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { rawMessage, startImapServer } from '#tests/imap'
import { PrivateDevice, accessTo, databaseText, secretMail } from '#tests/private_mail'
import { ProviderMailbox } from '#tests/provider_services'

const DAY = 86_400_000

test.group('Private mail from Gmail and Microsoft 365, on the website', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  /** Ada's browser, signed in at the provider. */
  async function ada(provider: 'google' | 'microsoft' = 'google') {
    const there = new ProviderMailbox()
    const service = () =>
      provider === 'google'
        ? new GmailApi('good-token', there.gmail)
        : new GraphApi('good-token', there.graph)
    const page = await PrivateDevice.open()
    const box = page.settings.addMailbox('ada@example.com', provider)
    const mailbox = page.vault.nameOf(box)!
    const { decode } = nodeHost().host
    const sync = async () => {
      await page.sync()
      const outcome = await syncInbox(service(), page.vault, mailbox, { decode })
      await page.sync()
      return outcome
    }
    const send = async () => {
      const outcomes = []
      for (const name of dueFrom(page.vault, mailbox)) {
        const boundary = () => randomBytes(9).toString('hex')
        outcomes.push(await sendThrough(service(), page.vault, name, boundary))
      }
      return outcomes.map(({ state }) => state)
    }
    const write = async (html = '<p>the treasure is under the oak</p>') => {
      const { id } = await page.writing.create({
        ...{ to: 'Grace Hopper <grace@example.org>', bcc: 'hidden@example.org' },
        ...{ subject: 'Quarterly secret', html },
      })
      await page.writing.send(id, {})
      return id
    }
    return { there, page, box, mailbox, sync, send, write }
  }

  for (const provider of ['google', 'microsoft'] as const) {
    test(`${provider}: the page brings new mail in, once, and the server can’t tell a thing`, async ({
      assert,
    }) => {
      const { there, page, sync } = await ada(provider)
      there.deliver(rawMessage(1), { at: Date.now() - DAY, labels: ['INBOX'] })
      there.deliver(secretMail())
      assert.deepEqual(await sync(), { fetched: 2, more: false, problem: null })
      const phone = await PrivateDevice.open(page)
      assert.isTrue(phone.find('Outside message 1').isRead)
      const secret = phone.find('Quarterly secret')
      assert.isFalse(secret.isRead)
      const opened = await phone.mail.show(secret.id)
      assert.include(opened.html, 'under the oak')
      assert.equal(opened.attachments[0].filename, 'map-of-the-garden.txt')
      const { fetched } = await sync()
      assert.equal(fetched, 0)
      assert.lengthOf(page.subjects('inbox'), 2)
      const stored = await databaseText()
      for (const word of ['good-token', 'under the oak', 'grace@example.org', 'ada@example.com']) {
        assert.notInclude(stored, word)
      }
    })

    test(`${provider}: read, flagged and moved, in Chatter and there`, async ({ assert }) => {
      const { there, page, sync } = await ada(provider)
      for (const n of [1, 2, 3]) there.deliver(rawMessage(n))
      await sync()
      const id = (n: number) => page.find(`Outside message ${n}`).id
      const labels = (n: number) => there.byMessageId(`<outside-${n}@example.org>`)!.labels

      await page.mail.update(id(1), { isRead: true, isStarred: true })
      await page.mail.update(id(2), { folder: 'archive' })
      // Meanwhile, in another mail app.
      labels(3).delete('UNREAD')
      labels(3).add('STARRED')
      await sync()

      assert.isFalse(labels(1).has('UNREAD'))
      assert.isTrue(labels(1).has('STARRED'))
      assert.isFalse(labels(2).has('INBOX'))
      assert.isTrue(labels(2).has('UNREAD'))
      assert.deepInclude(page.find('Outside message 3'), { isRead: true, isStarred: true })
      await sync()
      assert.lengthOf(page.subjects('inbox'), 2)
      assert.deepEqual(page.subjects('archive'), ['Outside message 2'])
    })

    test(`${provider}: sends each message once, with Bcc only for the provider to read`, async ({
      assert,
    }) => {
      const { there, page, send, write } = await ada(provider)
      const id = await write()
      assert.deepEqual(await send(), ['sent'])
      assert.deepEqual(await send(), [])
      assert.lengthOf(there.sent, 1)
      assert.include(there.sent[0], 'Bcc: hidden@example.org')
      assert.equal(page.mail.find(id)[1].folder, 'sent')
      await page.sync()
      assert.notInclude(await databaseText(), 'hidden@example.org')
    })
  }

  test('rules run on what’s new, not on what was there before', async ({ assert }) => {
    const { there, page, sync } = await ada()
    page.settings.addRule({
      ...{ name: 'All of it', match: 'all' },
      conditions: [{ field: 'subject', op: 'contains', value: 'message' }],
      actions: [{ type: 'move', folder: 'archive' }],
    })
    there.deliver(rawMessage(1), { at: Date.now() - DAY })
    there.deliver(rawMessage(2), { at: Date.now() + 1000 })
    await sync()
    assert.deepEqual(page.subjects('inbox'), ['Outside message 1'])
    assert.deepEqual(page.subjects('archive'), ['Outside message 2'])
    // It goes there at Gmail, too.
    await sync()
    assert.isFalse(there.byMessageId('<outside-2@example.org>')!.labels.has('INBOX'))
  })

  test('an app that looks later finds the same messages, and what’s still to do to them', async ({
    assert,
    cleanup,
  }) => {
    const { there, page, box, sync } = await ada()
    there.deliver(rawMessage(1))
    there.deliver(rawMessage(2))
    await sync()
    await page.mail.update(page.find('Outside message 1').id, { folder: 'archive' })
    await page.sync()

    const imap = await startImapServer(
      [{ raw: rawMessage(1) }, { raw: rawMessage(2) }],
      { Archive: { specialUse: '\\Archive' } },
      { tls: true }
    )
    cleanup(() => imap.close())
    const app = await PrivateDevice.open(page)
    const turn = () => app.turn(box, accessTo(imap, { port: 1 }), { older: true })
    const outcome = await turn()
    assert.isNull(outcome.problem)
    await turn()
    assert.lengthOf(imap.contents('Archive'), 1)
    assert.lengthOf(imap.contents('INBOX'), 1)
    await page.sync()
    assert.deepEqual(page.subjects('inbox'), ['Outside message 2'])
    assert.deepEqual(page.subjects('archive'), ['Outside message 1'])
  })

  test('a provider that signs the page out', async ({ assert }) => {
    const { there, page, sync } = await ada()
    there.deliver(rawMessage(1))
    there.token = 'another'
    const { problem } = await sync()
    assert.match(problem!, /signed this device out/)
    assert.deepEqual(page.subjects('inbox'), [])
  })

  test('an answer that’s lost, or says something broke, is never sent again by itself', async ({
    assert,
  }) => {
    for (const trouble of ['taken, but lost', { status: 503, body: {} }] as const) {
      const { there, page, send, write } = await ada()
      const id = await write()
      there.sending = () => trouble
      assert.deepEqual(await send(), ['unsure'])
      assert.deepEqual(await send(), [])
      const seen = await page.mail.show(id)
      assert.equal(seen.sending, 'unsure')
      assert.isAtMost(there.sent.length, 1)
    }
  })

  test('refused, too large, or signed out: nothing went', async ({ assert }) => {
    const { there, page, send, write } = await ada('microsoft')
    const large = await write()
    await page.writing.cancel(large)
    await page.writing.attach(large, {
      ...{ filename: 'film.mov', contentType: 'video/quicktime', contentId: null },
      content: new Uint8Array(3 * 1024 * 1024),
    })
    await page.writing.send(large, {})
    assert.deepEqual(await send(), ['refused'])
    const tooLarge = await page.mail.show(large)
    assert.match(tooLarge.sendError!, /too large to send from the website/)
    const id = await write()
    there.token = 'another'
    assert.deepEqual(await send(), ['waiting'])
    there.token = 'good-token'
    there.sending = () => ({ status: 403, body: { error: { message: 'Looks like spam' } } })
    assert.deepEqual(await send(), ['refused'])
    const back = await page.mail.show(id)
    assert.equal(back.folder, 'drafts')
    assert.match(back.sendError!, /Looks like spam/)
    assert.lengthOf(there.sent, 0)
  })

  test('very long mail is kept as text, and a draft like that is refused', async ({ assert }) => {
    const { there, page, sync } = await ada()
    const html = `<p>${'楽'.repeat(1_900_000)}</p>`
    const type = 'Content-Type: text/html; charset=utf-8\r\n'
    there.deliver(rawMessage(1).replace('\r\n\r\n', `\r\n${type}\r\n${html}`))
    const { fetched, problem } = await sync()
    assert.deepEqual([fetched, problem], [1, null])
    const seen = await page.mail.show(page.find('Outside message 1').id)
    assert.include(seen.textBody, '楽楽')
    await assert.rejects(() => page.writing.create({ html }), /too long/)
  })

  test('a Message-ID that Gmail replaced is known when the copy comes in', async ({ assert }) => {
    const { there, page, send, write } = await ada()
    const id = await write()
    there.renames = true
    await send()
    assert.equal(page.mail.find(id)[1].messageId, '<own@mail>')
  })
})
