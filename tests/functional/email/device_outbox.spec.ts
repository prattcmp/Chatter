import type { AddressInfo, Socket } from 'node:net'
import tls from 'node:tls'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import PushRegistration from '#models/push_registration'
import MailSeal from '#services/mail/mail_seal'
import Scheduler from '#services/mail/scheduler'
import { sqlTime } from '#services/database'
import PushService, { NEW_MAIL, READY_TO_SEND } from '#services/push_service'
import type { Chatter } from '#shared/mail/device/courier_api'
import { type OutgoingDraft, runMailJob } from '#shared/mail/device/jobs'
import type { Attempt } from '#shared/mail/device/outbox'
import { Sealer } from '#shared/mail/device/seal_message'
import { syncMailbox } from '#shared/mail/device/sync'
import { nodeHost, testCertificate } from '#tests/device_host'
import { call } from '#tests/e2ee_helpers'
import { freshMail, person } from '#tests/email_helpers'
import { overrideConfig } from '#tests/helpers'
import { startImapServer } from '#tests/imap'
import { Phone, chatterWith, deviceKey, leaked } from '#tests/mail_phone'

const SUBJECT = 'Quarterly secret'
const TEXT = 'the treasure is under the oak'
const TO = 'grace@example.org'

/** Where a mail server can go wrong with a message. */
type Trouble = 'at DATA' | 'after taking it' | 'refuses it' | null

/** A mail server that keeps what it was given in full, and can drop the line at any point. */
async function mailServer() {
  const taken: string[] = []
  const sockets = new Set<Socket>()
  const state = { trouble: null as Trouble, onData: () => {} }
  const running = tls.createServer(testCertificate, (socket) => {
    sockets.add(socket)
    let message: string | null = null
    let held = ''
    socket.on('error', () => undefined)
    socket.write('220 hi\r\n')
    socket.on('data', (data) => {
      held += data.toString('latin1')
      for (;;) {
        if (message !== null) {
          const end = held.indexOf('\r\n.\r\n')
          if (end < 0) return
          message = held.slice(0, end)
          held = held.slice(end + 5)
          if (state.trouble === 'refuses it') {
            socket.write('550 5.7.1 That looks like spam\r\n')
          } else {
            taken.push(message)
            if (state.trouble === 'after taking it') return void socket.destroy()
            socket.write('250 taken\r\n')
          }
          message = null
          continue
        }
        const end = held.indexOf('\r\n')
        if (end < 0) return
        const line = held.slice(0, end)
        held = held.slice(end + 2)
        if (line === 'DATA') {
          state.onData()
          if (state.trouble === 'at DATA') return void socket.destroy()
          message = ''
          socket.write('354 go on\r\n')
        } else if (line.startsWith('EHLO')) socket.write('250-hi\r\n250 AUTH PLAIN\r\n')
        else if (line.startsWith('AUTH')) socket.write('235 ok\r\n')
        else socket.write('250 ok\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => running.listen(0, '127.0.0.1', resolve))
  const { port } = running.address() as AddressInfo
  return {
    taken,
    state,
    port,
    close() {
      for (const socket of sockets) socket.destroy()
      running.close()
    },
  }
}

const stateOf = async (attempt: Promise<Attempt>) => {
  const { state } = await attempt
  return state
}

test.group('Mail that people’s devices send', (group) => {
  freshMail(group)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.teardown(() => MailSeal.forgetBatches())

  async function ada(client: ApiClient, cleanup: (work: () => void) => void) {
    const user = await person('ada@example.com', 'Ada Lovelace')
    await MailAccount.query().where('userId', user.id).delete()
    const phone = await Phone.create(client, user)
    await phone.turnOn(client)
    await call(client, user, null, 'post', '/api/mail/accounts', {
      emailAddress: 'ada@example.com',
      fetchedBy: 'devices',
    })
    const [account] = await MailAccount.query().where('userId', user.id)
    const mail = await mailServer()
    cleanup(() => mail.close())
    const imap = await startImapServer([], { Sent: { specialUse: '\\Sent' } }, { tls: true })
    cleanup(() => void imap.close())
    const incoming = { host: 'localhost', port: imap.port, secure: false }
    const login = { user: 'testuser', password: 'testpass' }
    const access = {
      incoming,
      outgoing: { host: 'localhost', port: mail.port, secure: true },
      login,
    }
    const sealer = new Sealer(phone.sealing)
    const ask = (method: 'get' | 'post' | 'put', path: string, body?: object) =>
      call(client, user, null, method, path, body)

    let last = 0
    const head = (subject: string) => ({
      from: { name: 'Ada', address: 'ada@example.com' },
      to: [{ name: '', address: TO }],
      cc: [],
      bcc: [],
      subject,
      snippet: TEXT,
    })
    const body = (messageId: string | null) => ({
      html: `<p>${TEXT}</p>`,
      replyTo: [],
      messageId,
      inReplyTo: null,
      references: null,
      listUnsubscribe: null,
      listUnsubscribePost: false,
    })

    const newDraft = async () => {
      const parts = await sealer.parts(head(SUBJECT), { text: TEXT }, body(null))
      const added = await ask('post', '/api/mail/sealed-drafts', { ...parts, from: account.id })
      added.assertStatus(201)
      return added.body().message.id as number
    }

    /** As the app's page does for Send, or for a time. */
    const schedule = async (id: number, when: { sendAt?: string; delay?: number } = {}) => {
      const messageId = `<made-by-ada-${++last}@example.com>`
      const parts = await sealer.parts(head(SUBJECT), { text: TEXT }, body(messageId))
      const ids = sealer.ids({ messageId, inReplyTo: null, references: null })
      const path = `/api/mail/sealed-drafts/${id}/schedule`
      const reply = await ask('post', path, { ...parts, ...ids, ...when })
      const draft: OutgoingDraft = {
        messageId,
        ...head(SUBJECT),
        text: TEXT,
        html: `<p>${TEXT}</p>`,
        inReplyTo: null,
        references: null,
        files: [],
      }
      return { reply, held: { message: { id, salt: parts.seal.salt }, draft } }
    }
    type Held = Awaited<ReturnType<typeof schedule>>['held']

    /** One of Ada's devices. `chatter` can be made to fail. */
    const device = async (change = (chatter: Chatter) => chatter) => {
      const chatter = change(chatterWith(client, await deviceKey(user)))
      return {
        async send(held: Held): Promise<Attempt> {
          const { result } = await runMailJob(
            nodeHost().host,
            chatter,
            {},
            { kind: 'send', access, ...held, sentFolder: null }
          )
          return result
        },
        async report(attempt: Attempt): Promise<Attempt> {
          if (attempt.state !== 'unreported') throw new Error('Nothing to report')
          const { id, report } = attempt
          const job = { kind: 'report' as const, id, report }
          const { result } = await runMailJob(nodeHost().host, chatter, {}, job)
          return result
        },
        sync: () => {
          const mailbox = { accountId: account.id, incoming, login }
          const { host } = nodeHost()
          return syncMailbox(host, chatter, phone.sealing, mailbox, { older: true })
        },
      }
    }

    const outbox = async () => {
      const reply = await ask('get', '/api/mail/outbox')
      return reply.body().messages as { id: number; salt: string; in: number; state: string }[]
    }
    const waitingState = async () => {
      const [first] = await outbox()
      return first.state
    }
    const folderOf = async (id: number) => {
      const message = await Message.find(id)
      return message?.folder ?? null
    }
    return {
      user,
      account,
      phone,
      mail,
      imap,
      ask,
      newDraft,
      schedule,
      device,
      outbox,
      waitingState,
      folderOf,
    }
  }

  /** A server connection that stops for good once `path` is asked: the app was closed. */
  const diesAt = (path: string) => {
    let dead = false
    return (chatter: Chatter): Chatter => ({
      ...chatter,
      async request(method, at, body) {
        if (dead) throw new Error('Closed')
        if (!at.endsWith(path)) return chatter.request(method, at, body)
        dead = true
        throw new Error('Closed')
      },
    })
  }

  test('of many devices that try at once, one sends it', async ({ assert, client, cleanup }) => {
    const { mail, newDraft, schedule, device, outbox, folderOf, phone } = await ada(client, cleanup)
    const devices = await Promise.all(Array.from({ length: 6 }, () => device()))
    for (let round = 1; round <= 5; round++) {
      const id = await newDraft()
      const { held, reply } = await schedule(id)
      reply.assertStatus(200)
      // Twice each: a window and the app behind it.
      const attempts = [...devices, ...devices].map((one) => stateOf(one.send(held)))
      const states = await Promise.all(attempts)
      assert.deepEqual(states.toSorted(), [...Array(11).fill('gone'), 'sent'])
      assert.lengthOf(mail.taken, round)
      assert.equal(await folderOf(id), 'sent')
      const shown = await phone.show(client, id)
      assert.equal(await phone.subjectOf(shown), SUBJECT)
      assert.isNull(shown.sendAt)
    }
    assert.include(mail.taken[0], 'Message-ID: <made-by-ada-1@example.com>')
    assert.lengthOf(await outbox(), 0)
    assert.deepEqual(await leaked(), [])
  })

  test('a device that dies before the mail server has it: nobody tries again unasked', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, ask, newDraft, schedule, device, folderOf, waitingState } = await ada(
      client,
      cleanup
    )
    const id = await newDraft()
    const { held } = await schedule(id)
    const dying = await device(diesAt('/release'))
    mail.state.trouble = 'at DATA'
    assert.equal(await stateOf(dying.send(held)), 'unreported')
    mail.state.trouble = null
    const other = await device()
    assert.equal(await stateOf(other.send(held)), 'gone')
    assert.equal(await waitingState(), 'sending')
    // It can't be called back now, nor answered for yet.
    const cancel = await ask('post', `/api/mail/messages/${id}/cancel-send`, {})
    cancel.assertStatus(409)
    const early = await ask('post', `/api/mail/outbox/${id}/again`, {})
    early.assertStatus(409)

    await Scheduler.runDue(DateTime.now().plus({ minutes: 9 }))
    assert.equal(await waitingState(), 'sending')
    await Scheduler.runDue(DateTime.now().plus({ minutes: 11 }))
    assert.equal(await waitingState(), 'unsure')
    assert.equal(await stateOf(other.send(held)), 'gone')
    assert.lengthOf(mail.taken, 0)

    // Its owner looks, and wants to send it again: one goes out.
    const again = await ask('post', `/api/mail/outbox/${id}/again`, {})
    again.assertStatus(200)
    assert.equal(await folderOf(id), 'drafts')
    assert.equal(await stateOf(other.send(held)), 'gone')
    const second = await schedule(id)
    assert.equal(await stateOf(other.send(second.held)), 'sent')
    assert.lengthOf(mail.taken, 1)
  })

  test('a device that dies after the mail server has it: the Sent folder settles it', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, imap, ask, newDraft, schedule, device, folderOf, waitingState } = await ada(
      client,
      cleanup
    )
    const id = await newDraft()
    const { held } = await schedule(id)
    const dying = await device(diesAt('/sent'))
    assert.equal(await stateOf(dying.send(held)), 'unreported')
    assert.lengthOf(mail.taken, 1)
    await Scheduler.runDue(DateTime.now().plus({ minutes: 11 }))
    assert.equal(await waitingState(), 'unsure')

    // Its provider filed a copy: the next look at the mailbox finds it.
    imap.deliver(`${mail.taken[0]}\r\n`, 'Sent')
    const other = await device()
    const { problem } = await other.sync()
    assert.isNull(problem)
    assert.equal(await folderOf(id), 'sent')
    const sent = await Message.query().where('folder', 'sent')
    assert.lengthOf(sent, 1)
    assert.isNotNull(sent[0].imapUid)
    assert.equal(await stateOf(other.send(held)), 'gone')

    // Without a copy, its owner is asked, and says that it went.
    const next = await newDraft()
    const { held: another } = await schedule(next)
    const alsoDying = await device(diesAt('/sent'))
    await alsoDying.send(another)
    await Scheduler.runDue(DateTime.now().plus({ minutes: 11 }))
    const went = await ask('post', `/api/mail/outbox/${next}/went`, {})
    went.assertStatus(200)
    assert.equal(await folderOf(next), 'sent')
    assert.equal(await stateOf(other.send(another)), 'gone')
    assert.lengthOf(mail.taken, 2)
  })

  test('when the mail server’s answer is lost, its owner is asked at once', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, ask, newDraft, schedule, device, waitingState } = await ada(client, cleanup)
    const id = await newDraft()
    const { held } = await schedule(id)
    mail.state.trouble = 'after taking it'
    const phone = await device()
    assert.equal(await stateOf(phone.send(held)), 'unsure')
    mail.state.trouble = null
    assert.equal(await waitingState(), 'unsure')
    const shown = await ask('get', `/api/mail/messages/${id}`)
    assert.equal(shown.body().message.sending, 'unsure')
    assert.equal(await stateOf(phone.send(held)), 'gone')
    await Scheduler.runDue(DateTime.now().plus({ hours: 5 }))
    assert.equal(await stateOf(phone.send(held)), 'gone')
    assert.lengthOf(mail.taken, 1)
  })

  test('a lost line to Chatter changes nothing', async ({ assert, client, cleanup }) => {
    const { mail, newDraft, schedule, device, folderOf, waitingState } = await ada(client, cleanup)
    /** The first answer to `path` gets lost; `heard`: Chatter got the question. */
    const loses = (path: string, heard: boolean, times = 1) => {
      let left = times
      return (chatter: Chatter): Chatter => ({
        ...chatter,
        async request(method, at, body) {
          if (!at.endsWith(path) || left-- <= 0) return chatter.request(method, at, body)
          if (heard) await chatter.request(method, at, body)
          throw new Error('Lost')
        },
      })
    }
    let taken = 0
    for (const path of ['/claim', '/sent']) {
      for (const heard of [true, false]) {
        const id = await newDraft()
        const { held } = await schedule(id)
        const phone = await device(loses(path, heard))
        assert.equal(await stateOf(phone.send(held)), 'sent', `${path} ${heard}`)
        assert.equal(await folderOf(id), 'sent')
        assert.lengthOf(mail.taken, ++taken)
      }
    }

    // It stays away for longer: the claim is given back once it's there again.
    const id = await newDraft()
    const { held } = await schedule(id)
    const phone = await device((chatter) =>
      loses('/claim', true, 3)(loses('/release', false, 3)(chatter))
    )
    const kept = await phone.send(held)
    assert.equal(kept.state, 'unreported')
    assert.lengthOf(mail.taken, taken)
    assert.equal(await stateOf(phone.report(kept)), 'waiting')
    assert.equal(await stateOf(phone.send(held)), 'sent')
    assert.lengthOf(mail.taken, ++taken)

    // Or it went, and only Chatter doesn't know. Said late, that still counts.
    const next = await newDraft()
    const { held: another } = await schedule(next)
    const tablet = await device(loses('/sent', false, 3))
    const said = await tablet.send(another)
    assert.equal(said.state, 'unreported')
    await Scheduler.runDue(DateTime.now().plus({ minutes: 11 }))
    assert.equal(await waitingState(), 'unsure')
    assert.equal(await stateOf(tablet.report(said)), 'sent')
    assert.equal(await folderOf(next), 'sent')
    assert.lengthOf(mail.taken, ++taken)
  })

  test('a late one is sent once, whoever hears of it first, and says that it’s late', async ({
    assert,
    client,
    cleanup,
  }) => {
    const push = PushService.fake()
    cleanup(() => push.restore())
    const { user, mail, newDraft, schedule, device, outbox, ask } = await ada(client, cleanup)
    await PushRegistration.create({ userId: user.id, apnsToken: 'cd'.repeat(32) })
    const id = await newDraft()
    const past = await schedule(id, { sendAt: DateTime.now().minus({ hours: 1 }).toISO() })
    past.reply.assertStatus(422)
    const at = DateTime.now().plus({ hours: 1 })
    const { held, reply } = await schedule(id, { sendAt: at.toISO() })
    reply.assertStatus(200)
    const [waiting] = await outbox()
    assert.approximately(waiting.in, 3_600_000, 5000)
    assert.equal(waiting.salt, held.message.salt)

    // A device whose clock is ahead has to wait.
    const phone = await device()
    assert.deepEqual(await phone.send(held), { state: 'waiting', problem: null })
    await Scheduler.runDue(at.minus({ seconds: 5 }))
    assert.lengthOf(push.sent, 0)
    // First the phone is only woken. If nothing went by then, it says so, once.
    await Scheduler.runDue(at.plus({ seconds: 1 }))
    await Scheduler.runDue(at.plus({ seconds: 2 }))
    assert.deepEqual(
      push.sent.map(({ payload }) => payload),
      [NEW_MAIL]
    )
    await Scheduler.runDue(at.plus({ minutes: 3 }))
    await Scheduler.runDue(at.plus({ minutes: 4 }))
    assert.deepEqual(
      push.sent.map(({ payload }) => payload),
      [NEW_MAIL, READY_TO_SEND]
    )
    assert.lengthOf(mail.taken, 0)

    // Three hours late, the phone's owner taps it as the laptop opens.
    const due = DateTime.now().minus({ hours: 3 })
    await Message.query()
      .where('id', id)
      .update({ sendAt: sqlTime(due) })
    const laptop = await device()
    const states = await Promise.all([phone.send(held), laptop.send(held)])
    assert.sameMembers(
      states.map(({ state }) => state),
      ['sent', 'gone']
    )
    assert.lengthOf(mail.taken, 1)
    const shown = await ask('get', `/api/mail/messages/${id}`)
    assert.equal(shown.body().message.folder, 'sent')
    assert.approximately(Date.parse(shown.body().message.sendAt), due.toMillis(), 1000)
  })

  test('called back at that very moment: it goes, or it doesn’t, never both', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, ask, newDraft, schedule, device, folderOf } = await ada(client, cleanup)
    const phone = await device()
    const seen = new Set<string>()
    for (let round = 0; round < 12; round++) {
      const id = await newDraft()
      const { held } = await schedule(id)
      const before = mail.taken.length
      const cancelled = (async () => {
        await new Promise((resolve) => setTimeout(resolve, round * 2))
        return ask('post', `/api/mail/messages/${id}/cancel-send`, {})
      })()
      const [{ state }, cancel] = await Promise.all([phone.send(held), cancelled])
      const went = mail.taken.length - before
      assert.equal(cancel.status(), went ? 409 : 200)
      assert.equal(state, went ? 'sent' : 'gone')
      assert.equal(await folderOf(id), went ? 'sent' : 'drafts')
      seen.add(state)
      if (!went) {
        // Changed and sent again: the first version can't go any more.
        const { held: changed } = await schedule(id)
        assert.equal(await stateOf(phone.send(held)), 'gone')
        assert.equal(await stateOf(phone.send(changed)), 'sent')
        assert.lengthOf(mail.taken, before + 1)
      }
    }
    assert.isNotEmpty(seen)
  })

  test('a device that slept in the middle doesn’t finish what it began', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, newDraft, schedule, device, waitingState } = await ada(client, cleanup)
    const id = await newDraft()
    const { held } = await schedule(id)
    const clock = Date.now
    cleanup(() => void (Date.now = clock))
    mail.state.onData = () => (Date.now = () => clock() + 9 * 60_000)
    const phone = await device()
    const slept = await phone.send(held)
    Date.now = clock
    mail.state.onData = () => {}
    assert.equal(slept.state, 'waiting')
    assert.lengthOf(mail.taken, 0)
    assert.equal(await waitingState(), 'waiting')
    assert.equal(await stateOf(phone.send(held)), 'sent')
    assert.lengthOf(mail.taken, 1)
  })

  test('refused by the mail server: it’s a draft again, and says why', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { mail, newDraft, schedule, device, ask } = await ada(client, cleanup)
    const id = await newDraft()
    const { held } = await schedule(id)
    const phone = await device()
    mail.state.trouble = 'refuses it'
    assert.equal(await stateOf(phone.send(held)), 'refused')
    const shown = await ask('get', `/api/mail/messages/${id}`)
    assert.equal(shown.body().message.folder, 'drafts')
    assert.include(shown.body().message.sendError, 'That looks like spam')
    mail.state.trouble = null
    assert.equal(await stateOf(phone.send(held)), 'gone')
    // The line fails before the message is over: nothing went, so it goes on waiting.
    const { held: next } = await schedule(id)
    mail.state.trouble = 'at DATA'
    assert.equal(await stateOf(phone.send(next)), 'waiting')
    mail.state.trouble = null
    assert.equal(await stateOf(phone.send(next)), 'sent')
    assert.lengthOf(mail.taken, 1)
  })

  test('who sends a mailbox’s mail can’t change while some waits', async ({
    assert,
    client,
    cleanup,
  }) => {
    const { account, ask, newDraft, schedule, device, mail } = await ada(client, cleanup)
    const id = await newDraft()
    const { held } = await schedule(id, { delay: 30 })
    const plain = await startImapServer([], {})
    cleanup(() => void plain.close())
    const path = `/api/mail/accounts/${account.id}`
    const alwaysOn = {
      emailAddress: 'ada@example.com',
      fetchedBy: 'server',
      imapHost: '127.0.0.1',
      imapPort: plain.port,
      imapSecure: false,
      imapPassword: 'testpass',
    }
    const refused = await ask('put', path, alwaysOn)
    refused.assertStatus(409)
    // The server's own scheduler leaves it alone, however late it is.
    await Scheduler.runDue(DateTime.now().plus({ hours: 1 }))
    const [row] = await db.from('mail_messages').where('id', id)
    assert.equal(row.folder, 'scheduled')
    assert.isNull(row.send_claim)

    // Someone else's device gets nowhere with it.
    const eve = await person('eve@example.com', 'Eve')
    const hers = chatterWith(client, await deviceKey(eve))
    const claim = { claim: 'x'.repeat(24), salt: held.message.salt }
    await db.from('mail_messages').where('id', id).update({ send_at: '2020-01-01 00:00:00' })
    const reply = await hers.request('POST', `/api/mail/courier/outbox/${id}/claim`, claim)
    assert.equal(reply.status, 409)
    const none = chatterWith(client, 'nobody')
    const unknown = await none.request('POST', `/api/mail/courier/outbox/${id}/claim`, claim)
    assert.equal(unknown.status, 401)

    const phone = await device()
    assert.equal(await stateOf(phone.send(held)), 'sent')
    const switched = await ask('put', path, alwaysOn)
    switched.assertStatus(200)
    assert.lengthOf(mail.taken, 1)
  })
})
