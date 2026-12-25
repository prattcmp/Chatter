import { test } from '@japa/runner'
import Message from '#models/mail/message'
import { freshMail, localUser, person } from '#tests/email_helpers'

async function send(client: any, fields: Record<string, string | number>) {
  const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
  return client
    .post(`/api/mail/drafts/${draft.body().message.id}/send`)
    .json(fields)
    .withCsrfToken()
}

test.group('Everyday mail features', (group) => {
  freshMail(group)

  test('people you write to are suggested as you type', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'Grace Hopper <grace@navy.example>', subject: 'Hi' })
    await send(client, { to: 'grace@navy.example, alan@example.org', subject: 'Again' })
    const byName = await client.get('/api/mail/contacts').qs({ q: 'grac' })
    assert.deepEqual(byName.body().contacts[0], {
      name: 'Grace Hopper',
      address: 'grace@navy.example',
    })
    const byAddress = await client.get('/api/mail/contacts').qs({ q: 'example.org' })
    assert.deepEqual(
      byAddress.body().contacts.map((c: any) => c.address),
      ['alan@example.org']
    )
  })

  test('several messages can be changed at once', async ({ client, assert }) => {
    await localUser()
    for (const subject of ['One', 'Two', 'Three']) {
      await send(client, { to: 'ada@example.com', subject })
    }
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const ids = inbox.body().messages.map((m: any) => m.id)

    await client.post('/api/mail/messages/bulk').json({ ids, action: 'read' }).withCsrfToken()
    const unread = await client.get('/api/mail/messages').qs({ folder: 'inbox', filter: 'unread' })
    assert.lengthOf(unread.body().messages, 0)

    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: ids.slice(0, 1), action: 'star' })
      .withCsrfToken()
    const starred = await client
      .get('/api/mail/messages')
      .qs({ folder: 'inbox', filter: 'starred' })
    assert.lengthOf(starred.body().messages, 1)

    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: ids.slice(0, 2), action: 'move', folder: 'archive' })
      .withCsrfToken()
    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: ids.slice(2), action: 'delete' })
      .withCsrfToken()
    const folders = await client.get('/api/mail/folders')
    assert.equal(folders.body().folders.archive.total, 2)
    assert.equal(folders.body().folders.trash.total, 1)
  })

  test('someone else’s messages are left alone by a bulk change', async ({ client, assert }) => {
    await localUser()
    const bob = await person('bob@example.com')
    await send(client, { to: 'bob@example.com', subject: 'For Bob' })
    const bobs = await Message.query().where('userId', bob.id).firstOrFail()
    await client
      .post('/api/mail/messages/bulk')
      .json({ ids: [bobs.id], action: 'delete' })
      .withCsrfToken()
    await bobs.refresh()
    assert.equal(bobs.folder, 'inbox')
  })

  test('a message shows the rest of its conversation', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Plans' })
    const inbox = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const first = inbox.body().messages[0]
    const reply = await client
      .post('/api/mail/drafts')
      .json({ replyTo: first.id, mode: 'reply', to: 'ada@example.com' })
      .withCsrfToken()
    await client.post(`/api/mail/drafts/${reply.body().message.id}/send`).json({}).withCsrfToken()

    const listed = await client.get('/api/mail/messages').qs({ folder: 'inbox' })
    const latest = listed.body().messages[0]
    assert.equal(latest.subject, 'Re: Plans')
    const shown = await client.get(`/api/mail/messages/${latest.id}`)
    const subjects = shown.body().message.thread.map((m: any) => `${m.folder}:${m.subject}`)
    assert.includeMembers(subjects, ['inbox:Plans', 'sent:Plans', 'sent:Re: Plans'])
  })
})
