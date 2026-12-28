import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import { api } from '#tests/api'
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
  const draft = await api(client).post('/api/mail/drafts', {})
  const id = draft.body().message.id
  const response = await api(client).post(`/api/mail/drafts/${id}/send`, fields)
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

/** Mail from outside coming into the Inbox of `user`. */
async function arrive(user: User, headers: Record<string, string>, body: string, html?: string) {
  const options = { folder: 'inbox', source: 'imap' } as const
  return (await storeRawMessage(user.id, rawMail(headers, body, html), options))!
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

  test('back to Drafts when undone, or when the send fails, with the reason', async ({
    client,
    assert,
  }) => {
    await localUser()
    const { id, response } = await send(client, { to: 'ada@example.com', delay: 5 })
    response.assertStatus(200)
    assert.equal(await folderOf(id), 'scheduled')

    const undone = await api(client).post(`/api/mail/messages/${id}/cancel-send`)
    undone.assertStatus(200)
    assert.equal(undone.body().message.folder, 'drafts')
    await Scheduler.runDue(DateTime.now().plus({ minutes: 1 }))
    assert.equal(await folderOf(id), 'drafts')

    // A scheduled send that fails goes back to Drafts with the reason.
    // An SMTP server that isn't there.
    await sendThrough(1)
    const { id: secondId } = await send(client, { to: 'someone@elsewhere.example', delay: 5 })
    await Scheduler.runDue(DateTime.now().plus({ seconds: 10 }))
    const message = await Message.findOrFail(secondId)
    assert.equal(message.folder, 'drafts')
    assert.match(message.sendError ?? '', /Couldn't send it/)
    const listed = await api(client).get('/api/mail/messages', { folder: 'drafts' })
    assert.match(listed.body().messages[0].sendError, /Couldn't send it/)
  })

  test('a message sent for later, never in the past, waits in Scheduled, then goes', async ({
    client,
    assert,
  }) => {
    await localUser()
    const { response } = await send(client, {
      to: 'ada@example.com',
      sendAt: DateTime.now().minus({ hours: 1 }).toISO(),
    })
    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'sendAt' }] })

    // A message sent for later waits in Scheduled, then goes.
    const at = DateTime.now().plus({ hours: 2 })
    const { id, response: secondResponse } = await send(client, {
      to: 'ada@example.com',
      subject: 'Later',
      sendAt: at.toISO(),
    })
    secondResponse.assertStatus(200)
    assert.isTrue(secondResponse.body().scheduled)

    const scheduled = await api(client).get('/api/mail/messages', { folder: 'scheduled' })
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
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    assert.equal(inbox.body().messages[0].subject, 'Later')

    // Once it has gone, it can no longer be undone.
    const late = await api(client).post(`/api/mail/messages/${id}/cancel-send`)
    late.assertStatus(409)
    assert.equal(late.body().error, 'It has already been sent.')
  })
})

test.group('Snooze', (group) => {
  freshMail(group)

  async function inboxMessage(client: any) {
    await send(client, { to: 'ada@example.com', subject: 'Snooze me' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    return inbox.body().messages[0].id as number
  }

  test('snoozed mail waits, then comes back unread, or early', async ({ client, assert }) => {
    await localUser()
    const id = await inboxMessage(client)
    await api(client).get(`/api/mail/messages/${id}`) // read it
    const until = DateTime.now().plus({ days: 1 })
    const snoozed = await api(client).post(`/api/mail/messages/${id}/snooze`, {
      until: until.toISO(),
    })
    snoozed.assertStatus(200)
    assert.equal(snoozed.body().message.folder, 'snoozed')

    const folders = await api(client).get('/api/mail/folders')
    assert.equal(folders.body().folders.snoozed.total, 1)
    assert.equal(folders.body().folders.inbox.total, 0)

    const result = await Scheduler.runDue(until.plus({ minutes: 1 }))
    assert.equal(result.woken, 1)
    const back = await Message.findOrFail(id)
    assert.equal(back.folder, 'inbox')
    assert.isFalse(back.isRead)
    assert.isNull(back.snoozedUntil)

    // It can come back early, and only to a future time.
    const past = await api(client).post(`/api/mail/messages/${id}/snooze`, {
      until: DateTime.now().minus({ hours: 1 }).toISO(),
    })
    past.assertStatus(422)

    await api(client).post(`/api/mail/messages/${id}/snooze`, {
      until: DateTime.now().plus({ days: 3 }).toISO(),
    })
    const early = await api(client).post(`/api/mail/messages/${id}/unsnooze`)
    assert.equal(early.body().message.folder, 'inbox')
    assert.isNull(early.body().message.snoozedUntil)
  })

  test('several messages can be snoozed at once', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'One' })
    await send(client, { to: 'ada@example.com', subject: 'Two' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const ids = inbox.body().messages.map((m: any) => m.id)
    const response = await api(client).post('/api/mail/messages/bulk', {
      ids,
      action: 'snooze',
      until: DateTime.now().plus({ hours: 4 }).toISO(),
    })
    response.assertStatus(200)
    const snoozed = await api(client).get('/api/mail/messages', { folder: 'snoozed' })
    assert.lengthOf(snoozed.body().messages, 2)
  })
})

test.group('Muting, blocking, unsubscribing and marking all read', (group) => {
  freshMail(group)

  test('replies in a muted conversation skip the Inbox, and blocked senders go to Junk', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    const first = await arrive(
      user,
      { 'Message-ID': '<start@list.example>', 'Subject': 'Plans' },
      'Shall we?'
    )
    const muted = await api(client).post(`/api/mail/messages/${first.id}/mute`, { muted: true })
    muted.assertStatus(200)
    assert.equal(muted.body().message.folder, 'archive')
    assert.isTrue(muted.body().message.isMuted)

    const reply = await arrive(
      user,
      {
        'Message-ID': '<reply@list.example>',
        'In-Reply-To': '<start@list.example>',
        'References': '<start@list.example>',
        'Subject': 'Re: Plans',
      },
      'Yes!'
    )
    await drainBackground()
    const stored = await Message.findOrFail(reply.id)
    assert.equal(stored.folder, 'archive')
    assert.isTrue(stored.isMuted)

    // Unmuted, replies come to the Inbox again.
    await api(client).post(`/api/mail/messages/${first.id}/mute`, { muted: false })
    const another = await arrive(
      user,
      { 'Message-ID': '<again@list.example>', 'References': '<start@list.example>' },
      'Again'
    )
    assert.equal(await folderOf(another.id), 'inbox')

    // Blocking a sender sends their mail to Junk, as a rule.
    const message = await arrive(user, {}, 'Buy now')
    await drainBackground()
    const blocked = await api(client).post(`/api/mail/messages/${message.id}/block`)
    blocked.assertStatus(200)
    assert.equal(blocked.body().message.folder, 'junk')
    const rule = await Rule.findOrFail(blocked.body().rule.id)
    assert.equal(rule.name, 'Block news@list.example')

    const next = await arrive(user, {}, 'Buy more')
    await drainBackground()
    assert.equal(await folderOf(next.id), 'junk')
    // Someone else with a similar address isn't caught.
    const other = await arrive(user, { From: 'Not News <morenews@list.example>' }, 'Hello')
    await drainBackground()
    assert.equal(await folderOf(other.id), 'inbox')
  })

  test('unsubscribes with one click, by email, or by handing the app a web page', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const list = await webServer(() => [200, 'text/plain', 'ok'])
    cleanup(() => list.close())
    // One-click needs https; the test's server is http, so this checks the refusal first.
    const plain = await arrive(
      user,
      {
        'List-Unsubscribe': `<${list.url}/unsub?u=1>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      'Hi'
    )
    const shown = await api(client).get(`/api/mail/messages/${plain.id}`)
    assert.isNull(shown.body().message.unsubscribe)

    const message = await arrive(
      user,
      {
        'List-Unsubscribe':
          '<https://localhost:1/unsub?u=1>, <mailto:leave@list.example?subject=stop>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      'Hi'
    )
    const full = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.deepEqual(full.body().message.unsubscribe, { method: 'one-click', target: 'localhost' })
    // Nothing listens there over https: the failure is reported, not hidden.
    const failed = await api(client).post(`/api/mail/messages/${message.id}/unsubscribe`)
    failed.assertStatus(502)

    // Unsubscribing by email sends one, and a web page is handed to the app.
    const byEmail = (await storeRawMessage(
      user.id,
      rawMail({ 'List-Unsubscribe': '<mailto:leave@list.example?subject=stop%20please>' }, 'Hi'),
      { folder: 'inbox', source: 'imap', mailAccountId: await accountOf(user) }
    ))!
    const done = await api(client).post(`/api/mail/messages/${byEmail.id}/unsubscribe`)
    done.assertStatus(200)
    assert.deepEqual(done.body(), { method: 'email', done: true, to: 'leave@list.example' })
    const sent = await Message.query().where('folder', 'sent').firstOrFail()
    assert.equal(sent.subject, 'stop please')
    assert.equal(sent.to[0].address, 'leave@list.example')

    const byPage = await arrive(
      user,
      { 'List-Unsubscribe': '<https://list.example/leave?u=9>' },
      'Hi'
    )
    const page = await api(client).post(`/api/mail/messages/${byPage.id}/unsubscribe`)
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
    const response = await api(client).post('/api/mail/folders/inbox/read')
    assert.equal(response.body().changed, 2)
    const folders = await api(client).get('/api/mail/folders')
    assert.equal(folders.body().folders.inbox.unread, 0)
  })
})

test.group('Pictures from elsewhere, templates and .eml files', (group) => {
  freshMail(group)
  group.each.setup(() => forgetRemoteImages())

  async function withPicture(user: User, url: string) {
    return await arrive(user, {}, '', `<p>Hello</p><img src="${url}/logo.png" alt="Logo">`)
  }

  test('pictures load only when asked or from a trusted sender, and only if pictures', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const images = await webServer(() => [200, 'image/png', PNG])
    cleanup(() => images.close())
    const message = await withPicture(user, images.url)

    const plain = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.equal(plain.body().message.blockedImages, 1)
    assert.isFalse(plain.body().message.imagesShown)
    assert.notInclude(plain.body().message.html, 'data:image/png')
    assert.lengthOf(images.requests, 0)

    const shown = await api(client).get(`/api/mail/messages/${message.id}`, { images: true })
    assert.equal(shown.body().message.blockedImages, 0)
    assert.isTrue(shown.body().message.imagesShown)
    assert.include(shown.body().message.html, `data:image/png;base64,${PNG.toString('base64')}`)
    assert.lengthOf(images.requests, 1)

    // A trusted sender’s pictures are always shown.
    await api(client).post('/api/mail/trusted-senders', { address: 'News@List.example' })
    const list = await api(client).get('/api/mail/trusted-senders')
    assert.deepEqual(list.body().senders, ['news@list.example'])
    const secondShown = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.isTrue(secondShown.body().message.imagesShown)
    assert.isTrue(secondShown.body().message.senderTrusted)

    await client
      .delete('/api/mail/trusted-senders')
      .qs({ address: 'news@list.example' })
      .withCsrfToken()
    const again = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.isFalse(again.body().message.imagesShown)

    // Anything that isn’t a picture is left out.
    const secondImages = await webServer(() => [200, 'text/html', '<script>alert(1)</script>'])
    cleanup(() => secondImages.close())
    const secondMessage = await withPicture(user, secondImages.url)
    const thirdShown = await api(client).get(`/api/mail/messages/${secondMessage.id}`, {
      images: true,
    })
    assert.notInclude(thirdShown.body().message.html, 'data:')
    assert.equal(thirdShown.body().message.blockedImages, 1)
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
    const created = await api(client).post('/api/mail/templates', {
      name: 'Thanks',
      subject: 'Thank you',
      body: 'Thanks so much!',
    })
    created.assertStatus(201)
    const id = created.body().template.id
    await api(client).put(`/api/mail/templates/${id}`, {
      name: 'Thanks',
      body: 'Thank you so much!',
    })
    const list = await api(client).get('/api/mail/templates')
    assert.deepEqual(list.body().templates, [
      { id, name: 'Thanks', subject: '', body: 'Thank you so much!' },
    ])
    await api(client).delete(`/api/mail/templates/${id}`)
    const after = await api(client).get('/api/mail/templates')
    assert.lengthOf(after.body().templates, 0)
  })

  test('a message downloads as an .eml file', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'Grace <grace@example.com>', subject: 'Notes', body: 'See below' })
    const sent = await Message.query().where('folder', 'sent').firstOrFail()
    const response = await api(client).get(`/api/mail/messages/${sent.id}/eml`)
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
    const draft = await api(client).post('/api/mail/drafts', {})
    const id = draft.body().message.id
    const html =
      '<div><b>Bold</b> and <i>italic</i> <span style="color:red" onclick="x()">plain</span></div>' +
      '<ul><li>One</li><li>Two</li></ul><blockquote><div>Quoted</div></blockquote>' +
      '<div><a href="https://example.com/a">a link</a> <a href="javascript:alert(1)">bad</a></div>' +
      '<script>alert(1)</script><img src="https://tracker.example/x.png">'
    const saved = await api(client).put(`/api/mail/drafts/${id}`, {
      to: 'ada@example.com',
      subject: 'Formatted',
      html,
    })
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

    await api(client).post(`/api/mail/drafts/${id}/send`, {})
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
    const reply = await api(client).post('/api/mail/drafts', {
      replyTo: original.id,
      mode: 'reply',
    })
    const editHtml: string = reply.body().message.editHtml
    assert.match(
      editHtml,
      /<div>On .+ wrote:<\/div><blockquote><div>Are you free\?<\/div><\/blockquote>$/
    )
  })

  test('flags have colors, and taking the flag off clears it', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Flag me' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const id = inbox.body().messages[0].id
    const blue = await api(client).patch(`/api/mail/messages/${id}`, { flagColor: 'blue' })
    assert.include(blue.body().message, { isStarred: true, flagColor: 'blue' })
    const plain = await api(client).patch(`/api/mail/messages/${id}`, { isStarred: true })
    assert.equal(plain.body().message.flagColor, 'blue')
    const off = await api(client).patch(`/api/mail/messages/${id}`, { flagColor: null })
    assert.include(off.body().message, { isStarred: false, flagColor: null })
    const red = await api(client).patch(`/api/mail/messages/${id}`, { isStarred: true })
    assert.equal(red.body().message.flagColor, 'red')
    await api(client).post('/api/mail/messages/bulk', {
      ids: [id],
      action: 'star',
      flagColor: 'orange',
    })
    const orange = await Message.findOrFail(id)
    assert.equal(orange.flagColor, 'orange')
  })

  test('labels tag messages in any folder and list them; a rule can add one', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Trip plans' })
    await send(client, { to: 'ada@example.com', subject: 'Invoice' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const [invoice, trip] = inbox.body().messages
    const created = await api(client).post('/api/mail/labels', { name: 'Travel', color: 'green' })
    created.assertStatus(201)
    const label = created.body().label
    const twice = await api(client).post('/api/mail/labels', { name: 'Travel', color: 'blue' })
    twice.assertStatus(422)

    const tagged = await api(client).put(`/api/mail/messages/${trip.id}/labels`, {
      labelIds: [label.id],
    })
    assert.deepEqual(tagged.body().message.labelIds, [label.id])
    // It keeps its label when archived, and the label's list still has it.
    await api(client).patch(`/api/mail/messages/${trip.id}`, { folder: 'archive' })
    const listed = await api(client).get('/api/mail/messages', { folder: 'all', label: label.id })
    assert.deepEqual(
      listed.body().messages.map((m: any) => m.subject),
      ['Trip plans']
    )
    const labels = await api(client).get('/api/mail/labels')
    assert.include(labels.body().labels[0], { name: 'Travel', color: 'green', total: 1 })

    await api(client).post('/api/mail/messages/bulk', {
      ids: [invoice.id, trip.id],
      action: 'label',
      labelId: label.id,
    })
    const both = await api(client).get('/api/mail/messages', { folder: 'all', label: label.id })
    assert.lengthOf(both.body().messages, 2)
    await api(client).post('/api/mail/messages/bulk', {
      ids: [invoice.id],
      action: 'unlabel',
      labelId: label.id,
    })
    const one = await api(client).get('/api/mail/messages', { folder: 'all', label: label.id })
    assert.lengthOf(one.body().messages, 1)

    // Deleting the label leaves the message where it is.
    await api(client).delete(`/api/mail/labels/${label.id}`)
    const kept = await Message.findOrFail(trip.id)
    assert.equal(kept.folder, 'archive')
    const shown = await api(client).get(`/api/mail/messages/${trip.id}`)
    assert.deepEqual(shown.body().message.labelIds, [])

    // A rule can add a label to new mail.
    const secondCreated = await api(client).post('/api/mail/labels', {
      name: 'News',
      color: 'purple',
    })
    const labelId = secondCreated.body().label.id
    const rule = await api(client).post('/api/mail/rules', {
      name: 'Newsletters',
      match: 'all',
      conditions: [{ field: 'from', op: 'contains', value: 'list.example' }],
      actions: [{ type: 'label', labelId }],
    })
    rule.assertStatus(201)
    const message = await arrive(user, {}, 'Hi')
    await drainBackground()
    const secondShown = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.deepEqual(secondShown.body().message.labelIds, [labelId])
  })
})

test.group('Folders of your own', (group) => {
  freshMail(group)

  test('messages move into a folder, out of Trash back to it, and rules can file there', async ({
    client,
    assert,
  }) => {
    const user = await localUser()
    const created = await api(client).post('/api/mail/custom-folders', { name: 'Receipts' })
    created.assertStatus(201)
    const folder = created.body().folder
    const twice = await api(client).post('/api/mail/custom-folders', { name: 'Receipts' })
    twice.assertStatus(422)

    await send(client, { to: 'ada@example.com', subject: 'Order 1' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const [order] = inbox.body().messages
    const moved = await api(client).patch(`/api/mail/messages/${order.id}`, {
      folder: 'custom',
      customFolderId: folder.id,
    })
    assert.include(moved.body().message, { folder: 'custom', customFolderId: folder.id })

    await api(client).delete(`/api/mail/messages/${order.id}`)
    const restored = await api(client).post(`/api/mail/messages/${order.id}/restore`)
    assert.include(restored.body().message, { folder: 'custom', customFolderId: folder.id })

    const rule = await api(client).post('/api/mail/rules', {
      name: 'File receipts',
      match: 'all',
      conditions: [{ field: 'subject', op: 'contains', value: 'receipt' }],
      actions: [{ type: 'move', folder: 'custom', customFolderId: folder.id }],
    })
    rule.assertStatus(201)
    const incoming = await arrive(user, { Subject: 'Your receipt' }, 'Thanks')
    await drainBackground()
    const filed = await Message.findOrFail(incoming.id)
    assert.equal(filed.folder, 'custom')
    assert.equal(filed.customFolderId, folder.id)

    const list = await api(client).get('/api/mail/custom-folders')
    assert.include(list.body().folders[0], { name: 'Receipts', total: 2 })

    await api(client).put(`/api/mail/custom-folders/${folder.id}`, { name: 'Bills' })
    const removed = await api(client).delete(`/api/mail/custom-folders/${folder.id}`)
    assert.equal(removed.body().moved, 2)
    assert.equal(await folderOf(incoming.id), 'archive')
  })
})

test.group('Vacation reply', (group) => {
  freshMail(group)

  async function turnOn(client: any, extra: Record<string, unknown> = {}) {
    const response = await api(client).put('/api/mail/vacation', {
      enabled: true,
      body: 'Away until Monday.',
      ...extra,
    })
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

    const refused = await api(client).put('/api/mail/vacation', { enabled: true, body: '' })
    refused.assertStatus(422)
  })

  test('a mailbox’s own reply takes the place of the one for all while it’s on', async ({
    client,
    assert,
    cleanup,
  }) => {
    const user = await localUser()
    const smtp = await startSmtpServer()
    cleanup(() => smtp.close())
    await sendThrough(smtp.port)
    const mailbox = await accountOf(user)
    const own = `/api/mail/accounts/${mailbox}/vacation`

    // Never set: off, so the one for all of them goes out.
    const none = await api(client).get(own)
    none.assertStatus(200)
    assert.isFalse(none.body().vacation.enabled)
    await turnOn(client, { body: 'Everyone: away.' })
    await incoming(user, { From: 'Al <al@else.example>' })
    assert.include(smtp.received.at(-1)!.raw, 'Everyone: away.')

    // Its own, on: that one instead, subject and all.
    const set = await api(client).put(own, {
      enabled: true,
      subject: 'Work is closed',
      body: 'This mailbox: away.',
    })
    set.assertStatus(200)
    assert.deepInclude(set.body().vacation, { enabled: true, subject: 'Work is closed' })
    await incoming(user, { From: 'Bea <bea@else.example>' })
    assert.include(smtp.received.at(-1)!.raw, 'This mailbox: away.')
    assert.include(smtp.received.at(-1)!.raw, 'Subject: Work is closed')

    // Its own with later dates still stands in for the other: nothing until then.
    await api(client).put(own, {
      enabled: true,
      body: 'Later.',
      startsAt: DateTime.now().plus({ days: 3 }).toISO(),
    })
    const sent = smtp.received.length
    await incoming(user, { From: 'Cal <cal@else.example>' })
    assert.lengthOf(smtp.received, sent)

    // Off again: back to the one for all.
    await api(client).put(own, { enabled: false, body: '' })
    await incoming(user, { From: 'Dee <dee@else.example>' })
    assert.include(smtp.received.at(-1)!.raw, 'Everyone: away.')

    // Checked like the other, and only for one's own mailboxes.
    const empty = await api(client).put(own, { enabled: true, body: ' ' })
    empty.assertStatus(422)
    const other = await api(client).get(`/api/mail/accounts/${mailbox + 1000}/vacation`)
    other.assertStatus(404)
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

    const shown = await api(client).get(`/api/mail/messages/${message.id}`)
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

    const answered = await api(client).post(`/api/mail/messages/${message.id}/rsvp`, {
      response: 'accepted',
    })
    answered.assertStatus(200)
    assert.lengthOf(smtp.received, 1)
    const reply = smtp.received[0]
    assert.deepEqual(reply.to, ['priya@cal.example'])
    assert.include(reply.raw, 'Subject: Accepted: Planning, Q1')
    assert.include(reply.raw, 'method=REPLY')
    const unfolded = reply.raw.replace(/\r?\n[ \t]/g, '')
    assert.match(unfolded, /ATTENDEE;PARTSTAT=ACCEPTED;CN=[^:]+:mailto:ada@example\.com/)
    assert.include(unfolded, 'UID:planning-42@cal.example')

    const again = await api(client).get(`/api/mail/messages/${message.id}`)
    assert.equal(again.body().message.invite.response, 'accepted')
    const file = await api(client).get(`/api/mail/messages/${message.id}/invite.ics`)
    file.assertStatus(200)
    assert.include(file.text() || Buffer.from(file.body()).toString(), 'BEGIN:VCALENDAR')
  })
})
