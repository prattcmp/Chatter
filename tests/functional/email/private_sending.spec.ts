import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import User from '#models/user'
import PushRegistration from '#models/push_registration'
import MailWakes from '#services/mail/mail_wakes'
import PushService, { NEW_MAIL, READY_TO_SEND } from '#services/push_service'
import type { MessageRecord } from '#shared/mail/private/records'
import { SILENT_MS, settleSilent } from '#shared/mail/private/outbox'
import { call } from '#tests/e2ee_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { startImapServer } from '#tests/imap'
import { PrivateDevice, aRandomId, accessTo, smtpWithTrouble } from '#tests/private_mail'

test.group('Sending Private mail', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.timeout(60_000)

  async function ada(cleanup: (work: () => void | Promise<void>) => void, devices = 2) {
    const imap = await startImapServer([], { Sent: { specialUse: '\\Sent' } }, { tls: true })
    cleanup(() => imap.close())
    const smtp = await smtpWithTrouble()
    cleanup(() => smtp.close())
    const first = await PrivateDevice.open()
    const box = first.settings.addMailbox('ada@example.com', 'imap')
    await first.sync()
    const all = [first]
    while (all.length < devices) all.push(await PrivateDevice.open(first))
    const access = accessTo(imap, smtp)
    const send = (device: PrivateDevice, options = {}) => device.turn(box, access, options)
    /** Written on the first device. */
    const write = async (when = {}, device = first) => {
      const { id } = await device.writing.create({ to: 'grace@example.org', subject: 'Plans' })
      await device.writing.send(id, {}, when)
      return id
    }
    const folderOf = async (device: PrivateDevice, id: number) => {
      await device.sync()
      return device.mail.find(id)[1].folder
    }
    return { imap, smtp, all, box, access, send, write, folderOf }
  }

  test('of many devices that try at once, one sends it', async ({ assert, cleanup }) => {
    const { smtp, all, send, write, folderOf } = await ada(cleanup, 6)
    const id = await write()
    const turns = await Promise.all(all.map((device) => send(device, { onlySend: true })))
    assert.lengthOf(smtp.taken, 1)
    const states = turns.flatMap(({ sent }) => sent.map(({ state }) => state))
    assert.lengthOf(
      states.filter((state) => state === 'sent'),
      1
    )
    for (const device of all) assert.equal(await folderOf(device, id), 'sent')
  })

  test('a device that dies in the middle: nobody tries again unasked', async ({
    assert,
    cleanup,
  }) => {
    const { smtp, all, send, write, folderOf } = await ada(cleanup)
    const [laptop, phone] = all
    const id = await write()
    // It claims the message, and is never heard of again.
    await laptop.sync()
    laptop.after = (operation) => {
      if (operation !== 'vault/write') return
      laptop.before = () => {
        throw new TypeError('the lid is closed')
      }
      throw new TypeError('the lid closed')
    }
    await send(laptop, { onlySend: true }).catch(() => undefined)
    const { sent } = await send(phone, { onlySend: true })
    assert.deepEqual(sent, [])
    assert.lengthOf(smtp.taken, 0)
    assert.equal(phone.mail.shown.item(phone.mail.find(id)).sending, 'sending')

    // Long enough by the phone's own clock, its owner is asked.
    const now = Date.now()
    await settleSilent(phone.vault, now)
    await settleSilent(phone.vault, now + SILENT_MS + 1)
    assert.equal(phone.mail.shown.item(phone.mail.find(id)).sending, 'unsure')
    await send(phone, { onlySend: true })
    assert.lengthOf(smtp.taken, 0)

    await phone.writing.settle(id, false)
    await send(phone, { onlySend: true })
    assert.lengthOf(smtp.taken, 1)
    assert.equal(await folderOf(phone, id), 'sent')
  })

  test('an answer that’s lost after the mail server has it: its owner is asked', async ({
    assert,
    cleanup,
  }) => {
    const { smtp, all, send, write } = await ada(cleanup)
    const [laptop, phone] = all
    const id = await write()
    smtp.state.trouble = 'after taking it'
    const { sent } = await send(laptop, { onlySend: true })
    assert.deepEqual(sent, [{ state: 'unsure' }])
    smtp.state.trouble = null
    await send(phone, { onlySend: true })
    await send(laptop, { onlySend: true })
    assert.lengthOf(smtp.taken, 1)
    await phone.writing.settle(id, true)
    assert.equal(phone.mail.find(id)[1].folder, 'sent')
    await assert.rejects(() => laptop.writing.settle(id, false), 'That has been settled already.')
    await send(laptop, { onlySend: true })
    assert.lengthOf(smtp.taken, 1)
  })

  test('unsure, and then its copy turns up in Sent: that settles it', async ({
    assert,
    cleanup,
  }) => {
    const { imap, smtp, all, send, write, folderOf } = await ada(cleanup)
    const [laptop, phone] = all
    await send(phone)
    const id = await write()
    smtp.state.trouble = 'after taking it'
    await send(laptop, { onlySend: true })
    smtp.state.trouble = null
    // The mail server files what's sent through it.
    imap.deliver(smtp.taken[0], 'Sent')
    await send(phone)
    assert.equal(await folderOf(laptop, id), 'sent')
    assert.lengthOf(laptop.subjects('sent'), 1)
  })

  test('a claim whose answer is lost is still this device’s own', async ({ assert, cleanup }) => {
    const { smtp, all, send, write, folderOf } = await ada(cleanup)
    const [laptop, phone] = all
    const id = await write()
    await laptop.sync()
    let lost = 0
    laptop.after = (operation) => {
      if (operation === 'vault/write' && !lost++) throw new TypeError('no answer')
    }
    const { sent } = await send(laptop, { onlySend: true })
    assert.deepEqual(sent, [{ state: 'sent' }])
    assert.equal(lost, 2)
    await send(phone, { onlySend: true })
    assert.lengthOf(smtp.taken, 1)
    assert.equal(await folderOf(phone, id), 'sent')
  })

  test('called back at that very moment: it goes, or it doesn’t, never both', async ({
    assert,
    cleanup,
  }) => {
    const { smtp, all, send, write, folderOf } = await ada(cleanup)
    const [laptop, phone] = all
    for (let round = 0; round < 6; round++) {
      const before = smtp.taken.length
      const id = await write()
      await phone.sync()
      const [back] = await Promise.allSettled([
        phone.writing.cancel(id),
        send(laptop, { onlySend: true }),
      ])
      const went = smtp.taken.length - before
      const folder = await folderOf(phone, id)
      if (back.status === 'fulfilled') {
        assert.equal(went, 0)
        assert.equal(folder, 'drafts')
      } else {
        assert.equal(went, 1)
        assert.equal(folder, 'sent')
      }
    }
  })

  test('deleted or changed while it waits: only if no device has begun', async ({
    assert,
    cleanup,
  }) => {
    const { smtp, all, send, write } = await ada(cleanup)
    const [laptop, phone] = all
    const id = await write()
    await phone.sync()
    await phone.mail.remove(id)
    await send(laptop, { onlySend: true })
    assert.lengthOf(smtp.taken, 0)

    const other = await write()
    await phone.sync()
    let refused = ''
    smtp.state.onData = async () => {
      await phone.sync()
      refused = await phone.mail.remove(other).then(
        () => 'deleted',
        (error: Error) => error.message
      )
    }
    await send(laptop, { onlySend: true })
    assert.equal(refused, 'It’s being sent now.')
    assert.lengthOf(smtp.taken, 1)
  })

  test('refused by the mail server: it’s a draft again, and says why', async ({
    assert,
    cleanup,
  }) => {
    const { smtp, all, send, write } = await ada(cleanup)
    const [laptop, phone] = all
    const id = await write()
    smtp.state.trouble = 'refuses it'
    const { sent } = await send(phone, { onlySend: true })
    assert.deepEqual(sent, [{ state: 'refused' }])
    await laptop.sync()
    const draft = laptop.mail.shown.item(laptop.mail.find(id))
    assert.equal(draft.folder, 'drafts')
    assert.include(draft.sendError!, 'spam')
    smtp.state.trouble = null
    await laptop.writing.send(id, { subject: 'Plans, again' })
    await send(phone, { onlySend: true })
    assert.include(smtp.taken[0], 'Subject: Plans, again')
  })

  test('later is later, and the server hears no more of it than a time', async ({
    assert,
    cleanup,
    client,
  }) => {
    const { smtp, all, send, write } = await ada(cleanup)
    const [laptop, phone] = all
    const at = new Date(Date.now() + 3_600_000).toISOString()
    const id = await write({ sendAt: at })
    const { sent, next } = await send(phone, { onlySend: true })
    assert.deepEqual(sent, [])
    assert.equal(next, Date.parse(at))
    // Its time has come.
    const [name, message] = phone.mail.find(id)
    const due = { ...message.sending!, at: new Date(Date.now() - 1000).toISOString() }
    phone.vault.set(name, { ...message, sending: due } satisfies MessageRecord)
    await phone.sync()
    await send(laptop, { onlySend: true })
    assert.lengthOf(smtp.taken, 1)

    const user = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada Lovelace',
      emailVerifiedAt: DateTime.now(),
    })
    await PushRegistration.create({ userId: user.id, apnsToken: 'a'.repeat(64) })
    const push = PushService.fake()
    cleanup(() => push.restore())
    const [first, second] = [aRandomId(), aRandomId()]
    for (const one of [first, second]) {
      const set = await call(client, user, null, 'post', '/api/mail/wakes', { id: one, at })
      set.assertBodyContains({ set: true })
    }
    await MailWakes.run()
    assert.lengthOf(push.sent, 0)
    const then = DateTime.fromISO(at) as DateTime<true>
    await laptop.ask('wake/clear', { ids: [first] })
    await MailWakes.run(then.plus({ seconds: 1 }))
    assert.deepEqual(
      push.sent.map(({ payload }) => payload),
      [NEW_MAIL]
    )
    await MailWakes.run(then.plus({ minutes: 1 }))
    assert.lengthOf(push.sent, 1)
    await MailWakes.run(then.plus({ minutes: 4 }))
    assert.deepEqual(push.sent.at(-1)!.payload, READY_TO_SEND)
    await MailWakes.run(then.plus({ minutes: 9 }))
    assert.lengthOf(push.sent, 2)
    await MailWakes.run(then.plus({ days: 8 }))
    assert.lengthOf(await db.from('mail_wakes'), 0)
  })
})
