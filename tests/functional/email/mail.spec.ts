import { test } from '@japa/runner'
import Message from '#models/mail/message'
import User from '#models/user'
import { freshMail, localUser, person, posted, sendThrough } from '#tests/email_helpers'
import { startSmtpServer } from '#tests/smtp'

/** Writes and sends a message as the local account, through the API. */
async function send(client: any, fields: Record<string, string | null>) {
  const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
  const id = draft.body().message.id
  return client.post(`/api/mail/drafts/${id}/send`).json(fields).withCsrfToken()
}

test.group('Writing and sending', (group) => {
  freshMail(group)

  test('a draft is saved as it changes, and listed in Drafts', async ({ client, assert }) => {
    await localUser()
    const created = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    created.assertStatus(201)
    const id = created.body().message.id

    const saved = await client
      .put(`/api/mail/drafts/${id}`)
      .json({ to: 'Bob <bob@example.com>, carol@example.com', subject: 'Plans', body: 'Lunch?' })
      .withCsrfToken()
    saved.assertStatus(200)
    assert.deepEqual(saved.body().message.to, [
      { name: 'Bob', address: 'bob@example.com' },
      { name: '', address: 'carol@example.com' },
    ])

    const drafts = await client.get('/api/mail/messages').qs({ folder: 'drafts' })
    assert.equal(drafts.body().messages.length, 1)
    assert.equal(drafts.body().messages[0].subject, 'Plans')
    assert.equal(drafts.body().messages[0].snippet, 'Lunch?')
  })

  test('an address it cannot read is pointed out', async ({ client }) => {
    await localUser()
    const created = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const response = await client
      .put(`/api/mail/drafts/${created.body().message.id}`)
      .json({ to: 'bob@example.com, nope' })
      .withCsrfToken()
    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'to', message: 'Check this address: nope' }] })
  })

  test('sending needs a recipient', async ({ client }) => {
    await localUser()
    const response = await send(client, { subject: 'Nobody' })
    response.assertStatus(422)
    response.assertBodyContains({ errors: [{ field: 'to' }] })
  })

  test('without a mail account, nothing can be sent', async ({ client, assert }) => {
    await localUser({ account: false })
    const response = await send(client, { to: 'bob@example.com', subject: 'Hi', body: 'Hello' })
    response.assertStatus(422)
    const drafts = await client.get('/api/mail/messages').qs({ folder: 'drafts' })
    assert.lengthOf(drafts.body().messages, 1)
    assert.lengthOf(posted(), 0)
  })

  test('mail goes out through your account, and Bcc stays private', async ({ client, assert }) => {
    const ada = await localUser()
    const bob = await person('bob@example.com')

    const response = await send(client, {
      to: 'Bob <bob@example.com>',
      bcc: 'ada@example.com',
      subject: 'Tea?',
      body: 'At four.\n\n> earlier words',
    })
    response.assertStatus(200)
    assert.lengthOf(posted(), 1)
    assert.sameMembers(posted()[0].to, ['bob@example.com', 'ada@example.com'])
    assert.notInclude(posted()[0].raw, 'Bcc')

    const received = await Message.query().where('userId', bob.id).firstOrFail()
    assert.equal(received.folder, 'inbox')
    assert.equal(received.subject, 'Tea?')
    assert.equal(received.fromAddress, 'ada@example.com')
    assert.equal(received.fromName, 'Ada Lovelace')
    assert.include(received.textBody, 'At four.')
    assert.isFalse(received.isRead)
    // Bcc stays private: Bob's copy doesn't say who else got it.
    assert.deepEqual(received.bcc, [])

    // Ada Bcc'd herself: her copy is in her Inbox as well as Sent.
    const own = await Message.query().where('userId', ada.id).orderBy('folder')
    assert.deepEqual(
      own.map((m) => m.folder),
      ['inbox', 'sent']
    )
  })

  test('To, Cc and Bcc all go to the server', async ({ client, assert, cleanup }) => {
    await localUser()
    const smtp = await startSmtpServer()
    cleanup(() => smtp.close())
    await sendThrough(smtp.port)

    const response = await send(client, {
      to: 'bob@example.com',
      cc: 'carol@example.com',
      bcc: 'dave@example.com',
      subject: 'Over SMTP',
      body: 'Real connection.',
    })
    response.assertStatus(200)
    assert.lengthOf(smtp.received, 1)
    const [mail] = smtp.received
    assert.equal(mail.from, 'ada@example.com')
    assert.sameMembers(mail.to, ['bob@example.com', 'carol@example.com', 'dave@example.com'])
    assert.include(mail.raw, 'Subject: Over SMTP')
    assert.notInclude(mail.raw, 'dave@example.com')
  })

  test('mail from a mail account goes through its own SMTP server, with its login', async ({
    client,
    assert,
    cleanup,
  }) => {
    await localUser({ account: false })
    const smtp = await startSmtpServer({ username: 'ada', password: 's3cret' })
    cleanup(() => smtp.close())

    const created = await client
      .post('/api/mail/accounts')
      .json({
        emailAddress: 'ada@work.example',
        displayName: 'Ada at work',
        signature: 'Ada\nAnalytical Engines Ltd',
        smtpHost: '127.0.0.1',
        smtpPort: smtp.port,
        smtpSecure: false,
        smtpUsername: 'ada',
        smtpPassword: 's3cret',
      })
      .withCsrfToken()
    created.assertStatus(201)
    assert.isTrue(created.body().account.hasSmtpPassword)
    assert.isTrue(created.body().account.isDefault)
    assert.notProperty(created.body().account, 'smtpPassword')

    // A new message is from the default account, with its signature.
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    assert.equal(draft.body().message.mailAccountId, created.body().account.id)
    assert.include(draft.body().message.textBody, '-- \nAda\nAnalytical Engines Ltd')

    const response = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/send`)
      .json({ to: 'bob@example.com', subject: 'Mine' })
      .withCsrfToken()
    response.assertStatus(200)
    assert.lengthOf(smtp.received, 1)
    assert.equal(smtp.received[0].from, 'ada@work.example')
    assert.include(smtp.received[0].raw, 'From: Ada at work <ada@work.example>')
  })

  test('when SMTP refuses, it stays a draft', async ({ client, assert, cleanup }) => {
    await localUser({ account: false })
    const smtp = await startSmtpServer({ username: 'ada', password: 'right' })
    cleanup(() => smtp.close())
    await client
      .post('/api/mail/accounts')
      .json({
        emailAddress: 'ada@work.example',
        smtpHost: '127.0.0.1',
        smtpPort: smtp.port,
        smtpUsername: 'ada',
        smtpPassword: 'wrong',
      })
      .withCsrfToken()

    const response = await send(client, { to: 'bob@example.com', subject: 'Refused' })
    response.assertStatus(502)
    assert.include(response.body().error, "Couldn't send it")
    const drafts = await client.get('/api/mail/messages').qs({ folder: 'drafts' })
    assert.equal(drafts.body().messages[0].subject, 'Refused')
  })
})

test.group('Reading and filing', (group) => {
  freshMail(group)

  async function inboxMessage(client: any) {
    await localUser()
    await person('bob@example.com')
    // Ada copies herself, so her Inbox has a message from her.
    const response = await send(client, {
      to: 'bob@example.com',
      cc: 'ada@example.com',
      subject: 'Notes',
      body: 'First line',
    })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    return { sent: response.body().message, received: inbox.body().messages[0] }
  }

  test('opening a message marks it read', async ({ client, assert }) => {
    const { received } = await inboxMessage(client)
    assert.isFalse(received.isRead)
    let folders = await client.get('/api/mail/folders')
    assert.equal(folders.body().folders.inbox.unread, 1)

    const opened = await client.get(`/api/mail/messages/${received.id}`)
    opened.assertStatus(200)
    assert.isTrue(opened.body().message.isRead)
    assert.include(opened.body().message.html, 'First line')
    folders = await client.get('/api/mail/folders')
    assert.equal(folders.body().folders.inbox.unread, 0)
  })

  test('star, move, trash, restore and delete for good', async ({ client, assert }) => {
    const { received } = await inboxMessage(client)
    const id = received.id

    await client.patch(`/api/mail/messages/${id}`).json({ isStarred: true }).withCsrfToken()
    const moved = await client
      .patch(`/api/mail/messages/${id}`)
      .json({ folder: 'archive' })
      .withCsrfToken()
    assert.equal(moved.body().message.folder, 'archive')
    assert.isTrue(moved.body().message.isStarred)

    const trashed = await client.delete(`/api/mail/messages/${id}`).withCsrfToken()
    assert.isFalse(trashed.body().deleted)
    assert.equal(trashed.body().message.folder, 'trash')

    const restored = await client.post(`/api/mail/messages/${id}/restore`).withCsrfToken()
    assert.equal(restored.body().message.folder, 'archive')

    await client.delete(`/api/mail/messages/${id}`).withCsrfToken()
    const gone = await client.delete(`/api/mail/messages/${id}`).withCsrfToken()
    assert.isTrue(gone.body().deleted)
    const missing = await client.get(`/api/mail/messages/${id}`)
    missing.assertStatus(404)
  })

  test('a message cannot be moved into Sent or Drafts by hand', async ({ client }) => {
    const { received } = await inboxMessage(client)
    const response = await client
      .patch(`/api/mail/messages/${received.id}`)
      .json({ folder: 'sent' })
      .accept('json')
      .withCsrfToken()
    response.assertStatus(422)
  })

  test('search looks at subject, sender and text', async ({ client, assert }) => {
    await inboxMessage(client)
    const hit = await client.get('/api/mail/messages').qs({ folder: 'inbox', q: 'first' })
    assert.lengthOf(hit.body().messages, 1)
    const wildcard = await client.get('/api/mail/messages').qs({ folder: 'inbox', q: '%' })
    assert.lengthOf(wildcard.body().messages, 0)
  })

  test('reply, reply all and forward start a draft from the message', async ({
    client,
    assert,
  }) => {
    const { received } = await inboxMessage(client)

    const reply = await client
      .post('/api/mail/drafts')
      .json({ replyTo: received.id, mode: 'reply' })
      .withCsrfToken()
    reply.assertStatus(201)
    const draft = reply.body().message
    assert.equal(draft.subject, 'Re: Notes')
    // Replying to her own message goes to whoever it was sent to.
    assert.deepEqual(
      draft.to.map((a: any) => a.address),
      ['bob@example.com']
    )
    assert.include(draft.textBody, '> First line')

    const all = await client
      .post('/api/mail/drafts')
      .json({ replyTo: received.id, mode: 'replyAll' })
      .withCsrfToken()
    assert.deepEqual(
      all.body().message.cc.map((a: any) => a.address),
      []
    )

    const forward = await client
      .post('/api/mail/drafts')
      .json({ replyTo: received.id, mode: 'forward' })
      .withCsrfToken()
    assert.equal(forward.body().message.subject, 'Fwd: Notes')
    assert.deepEqual(forward.body().message.to, [])
    assert.include(forward.body().message.textBody, 'Forwarded message')
  })

  test('a reply carries the threading headers', async ({ client, assert }) => {
    const { received } = await inboxMessage(client)
    const original = await Message.findOrFail(received.id)
    const reply = await client
      .post('/api/mail/drafts')
      .json({ replyTo: received.id, mode: 'reply' })
      .withCsrfToken()
    const draft = await Message.findOrFail(reply.body().message.id)
    assert.equal(draft.inReplyTo, original.messageId)
    assert.include(draft.references!, original.messageId!)
  })

  test('edit as new copies a sent message into a draft', async ({ client, assert }) => {
    const { sent } = await inboxMessage(client)
    const response = await client.post(`/api/mail/messages/${sent.id}/edit-as-new`).withCsrfToken()
    response.assertStatus(201)
    assert.equal(response.body().message.folder, 'drafts')
    assert.equal(response.body().message.subject, 'Notes')
  })

  test("someone else's message is not found", async ({ client }) => {
    const { received } = await inboxMessage(client)
    const bob = await User.findByOrFail('email', 'bob@example.com')
    const bobs = await Message.query().where('userId', bob.id).firstOrFail()
    const response = await client.get(`/api/mail/messages/${bobs.id}`)
    response.assertStatus(404)
    // Sanity: Ada's own is found.
    const own = await client.get(`/api/mail/messages/${received.id}`)
    own.assertStatus(200)
  })
})
