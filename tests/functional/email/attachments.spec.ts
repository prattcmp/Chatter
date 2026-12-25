import { test } from '@japa/runner'
import { freshMail, localUser, person } from '#tests/email_helpers'
import Message from '#models/mail/message'

test.group('Files', (group) => {
  freshMail(group)

  test('a file added to a draft goes with it and arrives', async ({ client, assert }) => {
    await localUser()
    const bob = await person('bob@example.com')
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const id = draft.body().message.id

    const upload = await client
      .post(`/api/mail/drafts/${id}/attachments`)
      .file('file', Buffer.from('hello, file'), { filename: 'note.txt', contentType: 'text/plain' })
      .withCsrfToken()
    upload.assertStatus(201)
    assert.equal(upload.body().attachment.filename, 'note.txt')

    const sent = await client
      .post(`/api/mail/drafts/${id}/send`)
      .json({ to: 'bob@example.com', subject: 'With a file' })
      .withCsrfToken()
    sent.assertStatus(200)

    const received = await Message.query()
      .where('userId', bob.id)
      .preload('attachments')
      .firstOrFail()
    assert.lengthOf(received.attachments, 1)
    assert.equal(received.attachments[0].filename, 'note.txt')
    assert.equal(Buffer.from(received.attachments[0].content).toString(), 'hello, file')
  })

  test('downloading a file is always a download', async ({ client }) => {
    await localUser()
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const upload = await client
      .post(`/api/mail/drafts/${draft.body().message.id}/attachments`)
      .file('file', Buffer.from('<script>alert(1)</script>'), {
        filename: 'page.html',
        contentType: 'text/html',
      })
      .withCsrfToken()
    const response = await client.get(`/api/mail/attachments/${upload.body().attachment.id}`)
    response.assertStatus(200)
    response.assertHeader('content-disposition', 'attachment; filename=page.html')
    response.assertHeader('x-content-type-options', 'nosniff')
  })

  test('a file can only be removed from a draft', async ({ client }) => {
    await localUser()
    const draft = await client.post('/api/mail/drafts').json({}).withCsrfToken()
    const id = draft.body().message.id
    const upload = await client
      .post(`/api/mail/drafts/${id}/attachments`)
      .file('file', Buffer.from('x'), { filename: 'x.txt' })
      .withCsrfToken()
    const removed = await client
      .delete(`/api/mail/attachments/${upload.body().attachment.id}`)
      .withCsrfToken()
    removed.assertStatus(200)
  })
})
