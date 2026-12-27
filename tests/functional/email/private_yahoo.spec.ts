import { test } from '@japa/runner'
import { yahooFilesIt } from '#shared/mail/device/jobs'
import { OAUTH_PROVIDERS } from '#shared/mail/oauth_providers'
import { isYahooServer, notYahoo, yahooAccess } from '#shared/mail/yahoo'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { rawMessage, startYahooServer } from '#tests/imap'
import { PrivateDevice, databaseText, smtpWithTrouble } from '#tests/private_mail'

const ADDRESS = 'ada@yahoo.com'
/** As Yahoo shows it, and what it stands for. */
const SHOWN = 'abcd efgh ijkl mnop'
const APP_PASSWORD = 'abcdefghijklmnop'

test.group('Private mail at Yahoo', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.timeout(60_000)

  async function ada(
    cleanup: (work: () => void | Promise<void>) => void,
    count = 0,
    messageLimit = 1000
  ) {
    const messages = Array.from({ length: count }, (_, n) => ({ raw: rawMessage(n + 1) }))
    const imap = await startYahooServer(messages, { messageLimit, tls: true })
    const smtp = await smtpWithTrouble()
    const { yahoo } = OAUTH_PROVIDERS
    const [before, wait] = [{ ...yahoo }, yahooFilesIt.after]
    yahoo.imap = { host: 'localhost', port: imap.port, secure: false }
    yahoo.smtp = { host: 'localhost', port: smtp.port, secure: true }
    yahooFilesIt.after = 0
    cleanup(async () => {
      Object.assign(yahoo, before)
      yahooFilesIt.after = wait
      await imap.close()
      smtp.close()
    })
    const laptop = await PrivateDevice.open()
    const box = laptop.settings.addMailbox(ADDRESS, 'yahoo')
    await laptop.sync()
    const turn = async (options = {}) => {
      const outcome = await laptop.turn(box, yahooAccess(ADDRESS, SHOWN), options)
      if (outcome.problem) throw new Error(outcome.problem)
      return outcome
    }
    return { imap, smtp, laptop, box, turn }
  }

  const inbox = (device: PrivateDevice) => device.mail.list({ folder: 'inbox' }).total

  test('a device signs in with the app password, and the server hears nothing of it', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, turn } = await ada(cleanup, 2)
    await turn({ older: true })
    imap.deliver(rawMessage(3))
    await turn()
    assert.equal(inbox(laptop), 3)

    // Read here is read at Yahoo; moved to Junk here goes to its Bulk folder.
    const { id } = laptop.find('Outside message 1')
    await laptop.mail.update(id, { isRead: true })
    await laptop.mail.update(id, { folder: 'junk' })
    await turn()
    const [bulk] = imap.contents('Bulk')
    assert.equal(bulk.subject, 'Outside message 1')
    assert.include(bulk.flags, '\\Seen')
    assert.lengthOf(imap.contents('INBOX'), 2)

    const text = await databaseText()
    for (const word of ['Outside message', ADDRESS, APP_PASSWORD, SHOWN, 'yahoo']) {
      assert.notInclude(text, word)
    }
  })

  test('a folder with more than Yahoo lists at once comes in whole, and stays', async ({
    assert,
    cleanup,
  }) => {
    const { imap, laptop, turn } = await ada(cleanup, 23, 5)
    await turn({ older: true })
    assert.equal(inbox(laptop), 23)
    // Nothing is taken for deleted because Yahoo stopped listing. What's deleted there is.
    imap.remove('INBOX', 'Outside message 3\r')
    await turn({ older: true })
    assert.equal(inbox(laptop), 22)
  })

  for (const files of [true, false]) {
    test(`${files ? 'when Yahoo files the sent copy itself, there’s no second one' : 'when it files none, Chatter does'}`, async ({
      assert,
      cleanup,
    }) => {
      const { imap, smtp, laptop, box, turn } = await ada(cleanup, 1)
      await turn({ older: true })
      const { id } = await laptop.writing.create({ from: box })
      const to = { to: 'grace@example.org', subject: 'Once', body: 'Only once' }
      await laptop.writing.send(id, to)
      if (files) {
        // Yahoo's own copy is there by the time Chatter looks.
        const [, message] = [...laptop.mail.shown.messages()].find(([, m]) => m.subject === 'Once')!
        imap.deliver(`Subject: Once\r\nMessage-ID: ${message.messageId}\r\n\r\nOnly once`, 'Sent')
      }
      const { sent } = await turn()
      assert.lengthOf(sent, 1)
      assert.lengthOf(smtp.taken, 1)
      assert.lengthOf(imap.contents('Sent'), 1)
      await turn({ older: true })
      assert.deepEqual(laptop.subjects('sent'), ['Once'])
    })
  }

  test('knows Yahoo’s servers, and what isn’t Yahoo Mail', ({ assert }) => {
    assert.isTrue(isYahooServer('imap.mail.yahoo.com'))
    assert.isFalse(isYahooServer('mail.yahoo.com.evil.example'))
    assert.isFalse(isYahooServer(null))
    assert.isNull(notYahoo(ADDRESS))
    assert.include(notYahoo('ada@yahoo.co.jp')!, 'Another provider')
    assert.equal(yahooAccess(ADDRESS, SHOWN).login.password, APP_PASSWORD)
  })
})
