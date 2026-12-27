import { test } from '@japa/runner'
import { api } from '#tests/api'
import Message from '#models/mail/message'
import { freshMail, localUser, person } from '#tests/email_helpers'

async function send(client: any, fields: Record<string, string | number>) {
  const draft = await api(client).post('/api/mail/drafts', {})
  return api(client).post(`/api/mail/drafts/${draft.body().message.id}/send`, fields)
}

test.group('Everyday mail features', (group) => {
  freshMail(group)

  test('people you write to are suggested as you type', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'Grace Hopper <grace@navy.example>', subject: 'Hi' })
    await send(client, { to: 'grace@navy.example, alan@example.org', subject: 'Again' })
    const byName = await api(client).get('/api/mail/contacts', { q: 'grac' })
    assert.deepEqual(byName.body().contacts[0], {
      name: 'Grace Hopper',
      address: 'grace@navy.example',
    })
    const byAddress = await api(client).get('/api/mail/contacts', { q: 'example.org' })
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
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const ids = inbox.body().messages.map((m: any) => m.id)

    await api(client).post('/api/mail/messages/bulk', { ids, action: 'read' })
    const unread = await api(client).get('/api/mail/messages', {
      folder: 'inbox',
      filter: 'unread',
    })
    assert.lengthOf(unread.body().messages, 0)

    await api(client).post('/api/mail/messages/bulk', { ids: ids.slice(0, 1), action: 'star' })
    const starred = await api(client).get('/api/mail/messages', {
      folder: 'inbox',
      filter: 'starred',
    })
    assert.lengthOf(starred.body().messages, 1)

    await api(client).post('/api/mail/messages/bulk', {
      ids: ids.slice(0, 2),
      action: 'move',
      folder: 'archive',
    })
    await api(client).post('/api/mail/messages/bulk', { ids: ids.slice(2), action: 'delete' })
    const folders = await api(client).get('/api/mail/folders')
    assert.equal(folders.body().folders.archive.total, 2)
    assert.equal(folders.body().folders.trash.total, 1)
  })

  test('someone else’s messages are left alone by a bulk change', async ({ client, assert }) => {
    await localUser()
    const bob = await person('bob@example.com')
    await send(client, { to: 'bob@example.com', subject: 'For Bob' })
    const bobs = await Message.query().where('userId', bob.id).firstOrFail()
    await api(client).post('/api/mail/messages/bulk', { ids: [bobs.id], action: 'delete' })
    await bobs.refresh()
    assert.equal(bobs.folder, 'inbox')
  })

  test('a message shows the rest of its conversation', async ({ client, assert }) => {
    await localUser()
    await send(client, { to: 'ada@example.com', subject: 'Plans' })
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const first = inbox.body().messages[0]
    const reply = await api(client).post('/api/mail/drafts', {
      replyTo: first.id,
      mode: 'reply',
      to: 'ada@example.com',
    })
    await api(client).post(`/api/mail/drafts/${reply.body().message.id}/send`, {})

    const listed = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    const latest = listed.body().messages[0]
    assert.equal(latest.subject, 'Re: Plans')
    const shown = await api(client).get(`/api/mail/messages/${latest.id}`)
    const subjects = shown.body().message.thread.map((m: any) => `${m.folder}:${m.subject}`)
    assert.includeMembers(subjects, ['inbox:Plans', 'sent:Plans', 'sent:Re: Plans'])
  })
})
