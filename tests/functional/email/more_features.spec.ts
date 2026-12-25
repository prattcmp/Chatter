import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import config from '@adonisjs/core/services/config'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import type User from '#models/user'
import Scheduler from '#services/mail/scheduler'
import { storeRawMessage } from '#services/mail/mail_store'
import { drainBackground } from '#services/mail/background'
import { forgetRemoteImages } from '#services/mail/remote_images'
import { BlockedAddressError } from '#services/public_net'
import { safeFetch } from '#services/mail/safe_fetch'
import { accountOf, freshMail, localUser, sendThrough } from '#tests/email_helpers'
import { startSmtpServer } from '#tests/smtp'

/** Writes a draft as the local account and sends it, with any of send's options. */
async function send(client: any, fields: Record<string, unknown>) {
  const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
  const id = draft.body().message.id
  const response = await client.post(`/api/mail/drafts/${id}/send`).json(fields).withCsrfToken()
  return { id, response }
}

async function folderOf(id: number) {
  const message = await Message.findOrFail(id)
  return message.folder
}

/** A message from outside, as IMAP or SMTP would hand it over. */
function rawMail(headers: Record<string, string>, body: string, html?: string) {
  const lines = Object.entries({
    'From': 'News <news@list.example>',
    'To': 'ada@example.com',
    'Subject': 'This week',
    'Message-ID': `<${Math.random().toString(36).slice(2)}@list.example>`,
    'Date': new Date().toUTCString(),
    'MIME-Version': '1.0',
    ...headers,
  }).map(([key, value]) => `${key}: ${value}`)
  if (html) {
    lines.push('Content-Type: text/html; charset=utf-8', '', html)
  } else {
    lines.push('Content-Type: text/plain; charset=utf-8', '', body)
  }
  return lines.join('\r\n')
}

/** A web server on this machine that records what it's asked and answers with `reply`. */
async function webServer(
  reply: (req: http.IncomingMessage, body: string) => [number, string, Buffer | string]
) {
  const requests: { method: string; url: string; body: string }[] = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', body })
      const [status, type, content] = reply(req, body)
      res.writeHead(status, { 'Content-Type': type })
      res.end(content)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { url: `http://127.0.0.1:${port}`, requests, close: () => void server.close() }
}

// A 1×1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

test.group('Send later and undo send', (group) => {
  freshMail(group)

  test('a message sent for later waits in Scheduled, then goes', async ({ client, assert }) => {
    await localUser()
    const at = DateTime.now().plus({ hours: 2 })
    const { id, response } = await send(client, {
      to: 'ada@example.com',
      subject: 'Later',
      sendAt: at.toISO(),
    })
    response.assertStatus(200)
    assert.isTrue(response.body().scheduled)

    const scheduled = await client.get('/api/mail/messages').qs({ folder: 'scheduled' })
    assert.equal(scheduled.body().messages[0].id, id)
    assert.closeTo(
      DateTime.fromISO(scheduled.body().messages[0].sendAt).toMillis(),
      at.toMillis(),
      1000
    )

    // Not yet.
    await Scheduler.runDue(DateTime.now().plus({ hours: 1 }))
    assert.equal(await folderOf(id), 'scheduled')

    const result = await Scheduler.runDue(at.plus({ seconds: 1 }))
    assert.equal(result.sent, 1)
    const sent = await Message.findOrFail(id)
    assert.equal(sent.folder, 'sent')
    assert.isNull(sent.sendAt)
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    assert.equal(inbox.body().messages[0].subject, 'Later')
  })

  test('undo send calls it back into Drafts before it goes', async ({ client, assert }) => {
    await localUser()
    const { id, response } = await send(client, { to: 'ada@example.com', delay: 5 })
    response.assertStatus(200)
    assert.equal(await folderOf(id), 'scheduled')

    const undone = await client.post(`/api/mail/messages/${id}/cancel-send`).withCsrfToken()
    undone.assertStatus(200)
    assert.equal(undone.body().message.folder, 'drafts')
    await Scheduler.runDue(DateTime.now().plus({ minutes: 1 }))
    assert.equal(await folderOf(id), 'drafts')
  })

  test('once it has gone, it can no longer be undone', async ({ client, assert }) => {
    await localUser()
    const { id } = await send(client, { to: 'ada@example.com', delay: 5 })
    await Scheduler.runDue(DateTime.now().plus({ seconds: 10 }))
    const late = await client.post(`/api/mail/messages/${id}/cancel-send`).withCsrfToken()
    late.assertStatus(409)
    assert.equal(late.body().error, 'It has already been sent.')
  })

  test('a time in the past is refused', async ({ client }) => {
    await localUser()
    const { response } = await send(client, {
      to: 'ada@example.com',
      sendAt: DateTime.now().minus({ hours: 1 }).toISO(),
    })
    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'sendAt' }] })
  })

  test('a scheduled send that fails goes back to Drafts with the reason', async ({
    client,
    assert,
  }) => {
    await localUser()
    // An SMTP server that isn't there.
    await sendThrough(1)
    const { id } = await send(client, { to: 'someone@elsewhere.example', delay: 5 })
    await Scheduler.runDue(DateTime.now().plus({ seconds: 10 }))
    const message = await Message.findOrFail(id)
    assert.equal(message.folder, 'drafts')
    assert.match(message.sendError ?? '', /Couldn't send it/)
    const listed = await client.get('/api/mail/messages').qs({ folder: 'drafts' })
    assert.match(listed.body().messages[0].sendError, /Couldn't send it/)
  })
})

test.group('Snooze', (group) => {
  freshMail(group)

  async function inboxMessage(client: any) {
    await send(client, { to: 'ada@example.com', subject: 'Snooze me' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    return inbox.body().messages[0].id as number
  }

  test('a snoozed message waits in Snoozed, then comes back unread', async ({ client, assert }) => {
    await localUser()
    const id = await inboxMessage(client)
    await client.get(`/api/mail/messages/${id}`) // read it
    const until = DateTime.now().plus({ days: 1 })
    const snoozed = await client
      .post(`/api/mail/messages/${id}/snooze`)
      .json({ until: until.toISO() })
      .withCsrfToken()
    snoozed.assertStatus(200)
    assert.equal(snoozed.body().message.folder, 'snoozed')

    const folders = await client.get('/api/mail/folders')
    assert.equal(folders.body().folders.snoozed.total, 1)
    assert.equal(folders.body().folders.inbox.total, 0)

    const result = await Scheduler.runDue(until.plus({ minutes: 1 }))
    assert.equal(result.woken, 1)
    const back = await Message.findOrFail(id)
    assert.equal(back.folder, 'inbox')
    assert.isFalse(back.isRead)
    assert.isNull(back.snoozedUntil)
  })

  test('it can come back early, and only to a future time', async ({ client, assert }) => {
    await localUser()
    const id = await inboxMessage(client)
    const past = await client
      .post(`/api/mail/messages/${id}/snooze`)
      .json({ until: DateTime.now().minus({ hours: 1 }).toISO() })
      .withCsrfToken()
    past.assertStatus(422)

    await client
      .post(`/api/mail/messages/${id}/snooze`)
      .json({ until: DateTime.now().plus({ days: 3 }).toISO() })
      .withCsrfToken()
    const early = await client.post(`/api/mail/messages/${id}/unsnooze`).withCsrfToken()
    assert.equal(early.body().message.folder, 'inbox')
    assert.isNull(early.body().message.snoozedUntil)
  })

  test('several messages can be snoozed at once', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'One' })
    await send(client, { to: 'ada@example.com', subject: 'Two' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const ids = inbox.body().messages.map((m: any) => m.id)
    const response = await client
      .post('/api/mail/messages/bulk')
      .json({ ids, action: 'snooze', until: DateTime.now().plus({ hours: 4 }).toISO() })
      .withCsrfToken()
    response.assertStatus(200)
    const snoozed = await client.get('/api/mail/messages').qs({ folder: 'snoozed' })
    assert.lengthOf(snoozed.body().messages, 2)
  })
})

test.group('Muting, blocking, unsubscribing and marking all read', (group) => {
  freshMail(group)

  test('replies in a muted conversation skip the Inbox', async ({ client, assert }) => {
    const user = await localUser()
    const first = (await storeRawMessage(
      user.id,
      rawMail({ 'Message-ID': '<start@list.example>', 'Subject': 'Plans' }, 'Shall we?'),
      { folder: 'inbox', source: 'imap' }
    ))!
    const muted = await client
      .post(`/api/mail/messages/${first.id}/mute`)
      .json({ muted: true })
      .withCsrfToken()
    muted.assertStatus(200)
    assert.equal(muted.body().message.folder, 'archive')
    assert.isTrue(muted.body().message.isMuted)

    const reply = (await storeRawMessage(
      user.id,
      rawMail(
        {
          'Message-ID': '<reply@list.example>',
          'In-Reply-To': '<start@list.example>',
          'References': '<start@list.example>',
          'Subject': 'Re: Plans',
        },
        'Yes!'
      ),
      { folder: 'inbox', source: 'imap' }
    ))!
    await drainBackground()
    const stored = await Message.findOrFail(reply.id)
    assert.equal(stored.folder, 'archive')
    assert.isTrue(stored.isMuted)

    // Unmuted, replies come to the Inbox again.
    await client.post(`/api/mail/messages/${first.id}/mute`).json({ muted: false }).withCsrfToken()
    const another = (await storeRawMessage(
      user.id,
      rawMail(
        { 'Message-ID': '<again@list.example>', 'References': '<start@list.example>' },
        'Again'
      ),
      { folder: 'inbox', source: 'imap' }
    ))!
    assert.equal(await folderOf(another.id), 'inbox')
  })

  test('blocking a sender sends their mail to Junk, as a rule', async ({ client, assert }) => {
    const user = await localUser()
    const message = (await storeRawMessage(user.id, rawMail({}, 'Buy now'), {
      folder: 'inbox',
      source: 'imap',
    }))!
    await drainBackground()
    const blocked = await client.post(`/api/mail/messages/${message.id}/block`).withCsrfToken()
    blocked.assertStatus(200)
    assert.equal(blocked.body().message.folder, 'junk')
    const rule = await Rule.findOrFail(blocked.body().rule.id)
    assert.equal(rule.name, 'Block news@list.example')

    const next = (await storeRawMessage(user.id, rawMail({}, 'Buy more'), {
      folder: 'inbox',
      source: 'imap',
    }))!
    await drainBackground()
    assert.equal(await folderOf(next.id), 'junk')
    // Someone else with a similar address isn't caught.
    const other = (await storeRawMessage(
      user.id,
      rawMail({ From: 'Not News <morenews@list.example>' }, 'Hello'),
      { folder: 'inbox', source: 'imap' }
    ))!
    await drainBackground()
    assert.equal(await folderOf(other.id), 'inbox')
  })

  test('one-click unsubscribe posts to the list', async ({ client, assert, cleanup }) => {
    const user = await localUser()
    const list = await webServer(() => [200, 'text/plain', 'ok'])
    cleanup(() => list.close())
    // One-click needs https; the test's server is http, so this checks the refusal first.
    const plain = (await storeRawMessage(
      user.id,
      rawMail(
        {
          'List-Unsubscribe': `<${list.url}/unsub?u=1>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        'Hi'
      ),
      { folder: 'inbox', source: 'imap' }
    ))!
    const shown = await client.get(`/api/mail/messages/${plain.id}`)
    assert.isNull(shown.body().message.unsubscribe)

    const message = (await storeRawMessage(
      user.id,
      rawMail(
        {
          'List-Unsubscribe':
            '<https://localhost:1/unsub?u=1>, <mailto:leave@list.example?subject=stop>',
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        'Hi'
      ),
      { folder: 'inbox', source: 'imap' }
    ))!
    const full = await client.get(`/api/mail/messages/${message.id}`)
    assert.deepEqual(full.body().message.unsubscribe, { method: 'one-click', target: 'localhost' })
    // Nothing listens there over https: the failure is reported, not hidden.
    const failed = await client.post(`/api/mail/messages/${message.id}/unsubscribe`).withCsrfToken()
    failed.assertStatus(502)
  })

  test('unsubscribing by email sends one, and a web page is handed to the app', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    const byEmail = (await storeRawMessage(
      user.id,
      rawMail({ 'List-Unsubscribe': '<mailto:leave@list.example?subject=stop%20please>' }, 'Hi'),
      { folder: 'inbox', source: 'imap', mailAccountId: await accountOf(user) }
    ))!
    const done = await client.post(`/api/mail/messages/${byEmail.id}/unsubscribe`).withCsrfToken()
    done.assertStatus(200)
    assert.deepEqual(done.body(), { method: 'email', done: true, to: 'leave@list.example' })
    const sent = await Message.query().where('folder', 'sent').firstOrFail()
    assert.equal(sent.subject, 'stop please')
    assert.equal(sent.to[0].address, 'leave@list.example')

    const byPage = (await storeRawMessage(
      user.id,
      rawMail({ 'List-Unsubscribe': '<https://list.example/leave?u=9>' }, 'Hi'),
      { folder: 'inbox', source: 'imap' }
    ))!
    const page = await client.post(`/api/mail/messages/${byPage.id}/unsubscribe`).withCsrfToken()
    assert.deepEqual(page.body(), {
      method: 'web',
      done: false,
      url: 'https://list.example/leave?u=9',
    })
  })

  test('a whole folder can be marked read', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'One' })
    await send(client, { to: 'ada@example.com', subject: 'Two' })
    const response = await client.post('/api/mail/folders/inbox/read').withCsrfToken()
    assert.equal(response.body().changed, 2)
    const folders = await client.get('/api/mail/folders')
    assert.equal(folders.body().folders.inbox.unread, 0)
  })
})

test.group('Pictures from elsewhere, templates and .eml files', (group) => {
  freshMail(group)
  group.each.setup(() => forgetRemoteImages())

  async function withPicture(user: User, url: string) {
    return (await storeRawMessage(
      user.id,
      rawMail({}, '', `<p>Hello</p><img src="${url}/logo.png" alt="Logo">`),
      { folder: 'inbox', source: 'imap' }
    ))!
  }

  test('pictures load only when asked, fetched by the server', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const images = await webServer(() => [200, 'image/png', PNG])
    cleanup(() => images.close())
    const message = await withPicture(user, images.url)

    const plain = await client.get(`/api/mail/messages/${message.id}`)
    assert.equal(plain.body().message.blockedImages, 1)
    assert.isFalse(plain.body().message.imagesShown)
    assert.notInclude(plain.body().message.html, 'data:image/png')
    assert.lengthOf(images.requests, 0)

    const shown = await client.get(`/api/mail/messages/${message.id}`).qs({ images: true })
    assert.equal(shown.body().message.blockedImages, 0)
    assert.isTrue(shown.body().message.imagesShown)
    assert.include(shown.body().message.html, `data:image/png;base64,${PNG.toString('base64')}`)
    assert.lengthOf(images.requests, 1)
  })

  test('a trusted sender’s pictures are always shown', async ({ client, assert, cleanup }) => {
    const user = await localUser()
    const images = await webServer(() => [200, 'image/png', PNG])
    cleanup(() => images.close())
    const message = await withPicture(user, images.url)

    await client
      .post('/api/mail/trusted-senders')
      .json({ address: 'News@List.example' })
      .withCsrfToken()
    const list = await client.get('/api/mail/trusted-senders')
    assert.deepEqual(list.body().senders, ['news@list.example'])
    const shown = await client.get(`/api/mail/messages/${message.id}`)
    assert.isTrue(shown.body().message.imagesShown)
    assert.isTrue(shown.body().message.senderTrusted)

    await client
      .delete('/api/mail/trusted-senders')
      .qs({ address: 'news@list.example' })
      .withCsrfToken()
    const again = await client.get(`/api/mail/messages/${message.id}`)
    assert.isFalse(again.body().message.imagesShown)
  })

  test('anything that isn’t a picture is left out', async ({ client, assert, cleanup }) => {
    const user = await localUser()
    const images = await webServer(() => [200, 'text/html', '<script>alert(1)</script>'])
    cleanup(() => images.close())
    const message = await withPicture(user, images.url)
    const shown = await client.get(`/api/mail/messages/${message.id}`).qs({ images: true })
    assert.notInclude(shown.body().message.html, 'data:')
    assert.equal(shown.body().message.blockedImages, 1)
  })

  test('the server only fetches from the public internet', async ({ assert, cleanup }) => {
    config.set('email.fetchPrivateAddresses', false)
    cleanup(() => config.set('email.fetchPrivateAddresses', true))
    for (const url of ['http://127.0.0.1:9/x.png', 'http://[::1]/x.png', 'http://10.1.2.3/x']) {
      await assert.rejects(() => safeFetch(url, { allowHttp: true }), BlockedAddressError)
    }
    await assert.rejects(() => safeFetch('http://localhost:9/x.png', { allowHttp: true }))
    await assert.rejects(() => safeFetch('http://example.com/x'), /Only https/)
  })

  test('templates are saved, changed and deleted', async ({ client, assert }) => {
    await localUser()
    const created = await client
      .post('/api/mail/templates')
      .json({ name: 'Thanks', subject: 'Thank you', body: 'Thanks so much!' })
      .withCsrfToken()
    created.assertStatus(201)
    const id = created.body().template.id
    await client
      .put(`/api/mail/templates/${id}`)
      .json({ name: 'Thanks', body: 'Thank you so much!' })
      .withCsrfToken()
    const list = await client.get('/api/mail/templates')
    assert.deepEqual(list.body().templates, [
      { id, name: 'Thanks', subject: '', body: 'Thank you so much!' },
    ])
    await client.delete(`/api/mail/templates/${id}`).withCsrfToken()
    const after = await client.get('/api/mail/templates')
    assert.lengthOf(after.body().templates, 0)
  })

  test('a message downloads as an .eml file', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'Grace <grace@example.com>', subject: 'Notes', body: 'See below' })
    const sent = await Message.query().where('folder', 'sent').firstOrFail()
    const response = await client.get(`/api/mail/messages/${sent.id}/eml`)
    response.assertStatus(200)
    response.assertHeader('content-type', 'message/rfc822')
    assert.include(response.header('content-disposition'), 'Notes.eml')
    const text = response.text() || Buffer.from(response.body()).toString()
    assert.include(text, 'Subject: Notes')
    assert.include(text, 'See below')
  })
})

test.group('Formatting, colored flags and labels', (group) => {
  freshMail(group)

  test('formatted text is cleaned, sent as HTML with a plain-text twin', async ({
    client,
    assert,
  }) => {
    await localUser()
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const id = draft.body().message.id
    const html =
      '<div><b>Bold</b> and <i>italic</i> <span style="color:red" onclick="x()">plain</span></div>' +
      '<ul><li>One</li><li>Two</li></ul><blockquote><div>Quoted</div></blockquote>' +
      '<div><a href="https://example.com/a">a link</a> <a href="javascript:alert(1)">bad</a></div>' +
      '<script>alert(1)</script><img src="https://tracker.example/x.png">'
    const saved = await client
      .put(`/api/mail/drafts/${id}`)
      .json({ to: 'ada@example.com', subject: 'Formatted', html })
      .withCsrfToken()
    const editHtml: string = saved.body().message.editHtml
    assert.include(editHtml, '<b>Bold</b>')
    assert.include(editHtml, '<ul><li>One</li><li>Two</li></ul>')
    assert.notInclude(editHtml, 'onclick')
    assert.notInclude(editHtml, 'style')
    assert.notInclude(editHtml, 'script')
    assert.notInclude(editHtml, 'javascript')
    assert.notInclude(editHtml, 'tracker')
    assert.equal(
      saved.body().message.textBody,
      'Bold and italic plain\n\n• One\n• Two\n\n> Quoted\n\na link (https://example.com/a) bad'
    )

    await client.post(`/api/mail/drafts/${id}/send`).json({}).withCsrfToken()
    const received = await Message.query().where('folder', 'inbox').firstOrFail()
    assert.include(received.htmlBody ?? '', '<b>Bold</b>')
    assert.include(received.htmlBody ?? '', '<blockquote style=')
    assert.include(received.textBody, '> Quoted')
  })

  test('a reply starts as formatted text with the quote and signature', async ({
    client,
    assert,
  }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Question', body: 'Are you free?' })
    const original = await Message.query().where('folder', 'inbox').firstOrFail()
    const reply = await client
      .post('/api/mail/drafts')
      .json({ replyTo: original.id, mode: 'reply' })
      .withCsrfToken()
    const editHtml: string = reply.body().message.editHtml
    assert.match(
      editHtml,
      /<div>On .+ wrote:<\/div><blockquote><div>Are you free\?<\/div><\/blockquote>$/
    )
  })

  test('flags have colors, and taking the flag off clears it', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Flag me' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const id = inbox.body().messages[0].id
    const blue = await client
      .patch(`/api/mail/messages/${id}`)
      .json({ flagColor: 'blue' })
      .withCsrfToken()
    assert.include(blue.body().message, { isStarred: true, flagColor: 'blue' })
    const plain = await client
      .patch(`/api/mail/messages/${id}`)
      .json({ isStarred: true })
      .withCsrfToken()
    assert.equal(plain.body().message.flagColor, 'blue')
    const off = await client
      .patch(`/api/mail/messages/${id}`)
      .json({ flagColor: null })
      .withCsrfToken()
    assert.include(off.body().message, { isStarred: false, flagColor: null })
    const red = await client
      .patch(`/api/mail/messages/${id}`)
      .json({ isStarred: true })
      .withCsrfToken()
    assert.equal(red.body().message.flagColor, 'red')
    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: [id], action: 'star', flagColor: 'orange' })
      .withCsrfToken()
    const orange = await Message.findOrFail(id)
    assert.equal(orange.flagColor, 'orange')
  })

  test('labels tag messages in any folder and list them', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Trip plans' })
    await send(client, { to: 'ada@example.com', subject: 'Invoice' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const [invoice, trip] = inbox.body().messages
    const created = await client
      .post('/api/mail/labels')
      .json({ name: 'Travel', color: 'green' })
      .withCsrfToken()
    created.assertStatus(201)
    const label = created.body().label
    const twice = await client
      .post('/api/mail/labels')
      .json({ name: 'Travel', color: 'blue' })
      .withCsrfToken()
    twice.assertStatus(422)

    const tagged = await client
      .put(`/api/mail/messages/${trip.id}/labels`)
      .json({ labelIds: [label.id] })
      .withCsrfToken()
    assert.deepEqual(tagged.body().message.labelIds, [label.id])
    // It keeps its label when archived, and the label's list still has it.
    await client.patch(`/api/mail/messages/${trip.id}`).json({ folder: 'archive' }).withCsrfToken()
    const listed = await client.get('/api/mail/messages').qs({ folder: 'all', label: label.id })
    assert.deepEqual(
      listed.body().messages.map((m: any) => m.subject),
      ['Trip plans']
    )
    const labels = await client.get('/api/mail/labels')
    assert.include(labels.body().labels[0], { name: 'Travel', color: 'green', total: 1 })

    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: [invoice.id, trip.id], action: 'label', labelId: label.id })
      .withCsrfToken()
    const both = await client.get('/api/mail/messages').qs({ folder: 'all', label: label.id })
    assert.lengthOf(both.body().messages, 2)
    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: [invoice.id], action: 'unlabel', labelId: label.id })
      .withCsrfToken()
    const one = await client.get('/api/mail/messages').qs({ folder: 'all', label: label.id })
    assert.lengthOf(one.body().messages, 1)

    // Deleting the label leaves the message where it is.
    await client.delete(`/api/mail/labels/${label.id}`).withCsrfToken()
    const kept = await Message.findOrFail(trip.id)
    assert.equal(kept.folder, 'archive')
    const shown = await client.get(`/api/mail/messages/${trip.id}`)
    assert.deepEqual(shown.body().message.labelIds, [])
  })

  test('a rule can add a label to new mail', async ({ client, assert }) => {
    const user = await localUser()
    const created = await client
      .post('/api/mail/labels')
      .json({ name: 'News', color: 'purple' })
      .withCsrfToken()
    const labelId = created.body().label.id
    const rule = await client
      .post('/api/mail/rules')
      .json({
        name: 'Newsletters',
        match: 'all',
        conditions: [{ field: 'from', op: 'contains', value: 'list.example' }],
        actions: [{ type: 'label', labelId }],
      })
      .withCsrfToken()
    rule.assertStatus(201)
    const message = (await storeRawMessage(user.id, rawMail({}, 'Hi'), {
      folder: 'inbox',
      source: 'imap',
    }))!
    await drainBackground()
    const shown = await client.get(`/api/mail/messages/${message.id}`)
    assert.deepEqual(shown.body().message.labelIds, [labelId])
  })
})

test.group('Folders of your own', (group) => {
  freshMail(group)

  test('messages move into a folder, out of Trash back to it, and rules can file there', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    const created = await client
      .post('/api/mail/custom-folders')
      .json({ name: 'Receipts' })
      .withCsrfToken()
    created.assertStatus(201)
    const folder = created.body().folder
    const twice = await client
      .post('/api/mail/custom-folders')
      .json({ name: 'Receipts' })
      .withCsrfToken()
    twice.assertStatus(422)

    await send(client, { to: 'ada@example.com', subject: 'Order 1' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const [order] = inbox.body().messages
    const moved = await client
      .patch(`/api/mail/messages/${order.id}`)
      .json({ folder: 'custom', customFolderId: folder.id })
      .withCsrfToken()
    assert.include(moved.body().message, { folder: 'custom', customFolderId: folder.id })

    await client.delete(`/api/mail/messages/${order.id}`).withCsrfToken()
    const restored = await client.post(`/api/mail/messages/${order.id}/restore`).withCsrfToken()
    assert.include(restored.body().message, { folder: 'custom', customFolderId: folder.id })

    const rule = await client
      .post('/api/mail/rules')
      .json({
        name: 'File receipts',
        match: 'all',
        conditions: [{ field: 'subject', op: 'contains', value: 'receipt' }],
        actions: [{ type: 'move', folder: 'custom', customFolderId: folder.id }],
      })
      .withCsrfToken()
    rule.assertStatus(201)
    const incoming = (await storeRawMessage(
      user.id,
      rawMail({ Subject: 'Your receipt' }, 'Thanks'),
      {
        folder: 'inbox',
        source: 'imap',
      }
    ))!
    await drainBackground()
    const filed = await Message.findOrFail(incoming.id)
    assert.equal(filed.folder, 'custom')
    assert.equal(filed.customFolderId, folder.id)

    const list = await client.get('/api/mail/custom-folders')
    assert.include(list.body().folders[0], { name: 'Receipts', total: 2 })

    await client
      .put(`/api/mail/custom-folders/${folder.id}`)
      .json({ name: 'Bills' })
      .withCsrfToken()
    const removed = await client.delete(`/api/mail/custom-folders/${folder.id}`).withCsrfToken()
    assert.equal(removed.body().moved, 2)
    assert.equal(await folderOf(incoming.id), 'archive')
  })
})

test.group('Vacation reply', (group) => {
  freshMail(group)

  async function turnOn(client: any, extra: Record<string, unknown> = {}) {
    const response = await client
      .put('/api/mail/vacation')
      .json({ enabled: true, body: 'Away until Monday.', ...extra })
      .withCsrfToken()
    response.assertStatus(200)
    return response
  }

  async function incoming(user: User, headers: Record<string, string> = {}) {
    const message = (await storeRawMessage(
      user.id,
      rawMail({ From: 'Bo <bo@else.example>', ...headers }, 'Hi'),
      {
        folder: 'inbox',
        source: 'imap',
        mailAccountId: await accountOf(user),
      }
    ))!
    await drainBackground()
    return message
  }

  test('people who write get it once every few days, robots and lists never', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const smtp = await startSmtpServer()
    cleanup(() => smtp.close())
    await sendThrough(smtp.port)

    // Off: nothing.
    await incoming(user)
    assert.lengthOf(smtp.received, 0)

    await turnOn(client, { subject: 'Out of office' })
    await incoming(user, { Subject: 'Question' })
    assert.lengthOf(smtp.received, 1)
    assert.deepEqual(smtp.received[0].to, ['bo@else.example'])
    assert.include(smtp.received[0].raw, 'Auto-Submitted: auto-replied')
    assert.include(smtp.received[0].raw, 'Subject: Out of office')
    assert.include(smtp.received[0].raw, 'Away until Monday.')

    // The same sender again soon: not again.
    await incoming(user, { Subject: 'Another question' })
    assert.lengthOf(smtp.received, 1)

    // Lists, robots, other auto-replies and Bcc: nothing.
    await incoming(user, { 'From': 'List <news@list.example>', 'List-Id': '<news.list.example>' })
    await incoming(user, { 'From': 'Bot <bot@robot.example>', 'Auto-Submitted': 'auto-generated' })
    await incoming(user, { From: 'Alerts <noreply@service.example>' })
    await incoming(user, { From: 'Cy <cy@else.example>', To: 'someone@else.example' })
    assert.lengthOf(smtp.received, 1)

    // Old mail (an account's first sync) isn't answered.
    await incoming(user, { From: 'Di <di@else.example>', Date: 'Tue, 01 Dec 2026 10:00:00 +0000' })
    assert.lengthOf(smtp.received, 1)
  })

  test('outside its dates, and for strangers with "only people I wrote to", nothing', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const smtp = await startSmtpServer()
    cleanup(() => smtp.close())
    await sendThrough(smtp.port)

    await turnOn(client, { startsAt: DateTime.now().plus({ days: 2 }).toISO() })
    await incoming(user)
    assert.lengthOf(smtp.received, 0)

    await turnOn(client, { startsAt: null, contactsOnly: true })
    await incoming(user)
    assert.lengthOf(smtp.received, 0)
    await send(client, { to: 'eve@else.example', subject: 'Hello' })
    const before = smtp.received.length
    await incoming(user, { From: 'Eve <eve@else.example>' })
    assert.equal(smtp.received.length, before + 1)

    const refused = await client
      .put('/api/mail/vacation')
      .json({ enabled: true, body: '' })
      .withCsrfToken()
    refused.assertStatus(422)
  })
})

test.group('Calendar invites', (group) => {
  freshMail(group)

  const ICS = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:planning-42@cal.example',
    'SEQUENCE:1',
    'DTSTART;TZID=America/New_York:20270105T100000',
    'DTEND;TZID=America/New_York:20270105T110000',
    'SUMMARY:Planning\\, Q1',
    'LOCATION:Room 4',
    'ORGANIZER;CN="Priya Raman":mailto:priya@cal.example',
    'ATTENDEE;CN=Ada;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:ada@example.com',
    'ATTENDEE;CN=Bo;PARTSTAT=ACCEPTED:mailto:bo@cal.example',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')

  function invite() {
    return [
      'From: Priya Raman <priya@cal.example>',
      'To: ada@example.com',
      'Subject: Invitation: Planning, Q1',
      `Message-ID: <invite-${Math.random().toString(36).slice(2)}@cal.example>`,
      `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'You are invited.',
      '--b',
      'Content-Type: text/calendar; charset=utf-8; method=REQUEST',
      'Content-Disposition: attachment; filename="invite.ics"',
      '',
      ICS,
      '--b--',
    ].join('\r\n')
  }

  test('an invite shows its event, and answering tells the organizer', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const smtp = await startSmtpServer()
    cleanup(() => smtp.close())
    await sendThrough(smtp.port)
    const message = (await storeRawMessage(user.id, invite(), {
      folder: 'inbox',
      source: 'imap',
      mailAccountId: await accountOf(user),
    }))!

    const shown = await client.get(`/api/mail/messages/${message.id}`)
    const event = shown.body().message.invite
    assert.include(event, {
      method: 'REQUEST',
      summary: 'Planning, Q1',
      location: 'Room 4',
      start: '2027-01-05T10:00:00.000-05:00',
      end: '2027-01-05T11:00:00.000-05:00',
      allDay: false,
      response: null,
    })
    assert.include(event.organizer, { name: 'Priya Raman', address: 'priya@cal.example' })

    const answered = await client
      .post(`/api/mail/messages/${message.id}/rsvp`)
      .json({ response: 'accepted' })
      .withCsrfToken()
    answered.assertStatus(200)
    assert.lengthOf(smtp.received, 1)
    const reply = smtp.received[0]
    assert.deepEqual(reply.to, ['priya@cal.example'])
    assert.include(reply.raw, 'Subject: Accepted: Planning, Q1')
    assert.include(reply.raw, 'method=REPLY')
    const unfolded = reply.raw.replace(/\r?\n[ \t]/g, '')
    assert.match(unfolded, /ATTENDEE;PARTSTAT=ACCEPTED;CN=[^:]+:mailto:ada@example\.com/)
    assert.include(unfolded, 'UID:planning-42@cal.example')

    const again = await client.get(`/api/mail/messages/${message.id}`)
    assert.equal(again.body().message.invite.response, 'accepted')
    const file = await client.get(`/api/mail/messages/${message.id}/invite.ics`)
    file.assertStatus(200)
    assert.include(file.text() || Buffer.from(file.body()).toString(), 'BEGIN:VCALENDAR')
  })
})
