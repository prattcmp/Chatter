import { test } from '@japa/runner'
import { api } from '#tests/api'
import { DateTime } from 'luxon'
import Message from '#models/mail/message'
import MailAccount from '#models/mail/mail_account'
import LocalAi from '#services/mail/local_ai'
import MailDeliveryService from '#services/mail/mail_delivery_service'
import { drainBackground } from '#services/mail/background'
import { accountOf, freshMail, localUser, person } from '#tests/email_helpers'

/** Bob (another account here) writes to Ada, so it arrives as new mail and the rules run. */
async function mailFromBob(subject: string, body = 'Hello') {
  const bob = await person('bob@example.com', 'Bob')
  const draft = await Message.create({
    userId: bob.id,
    folder: 'drafts',
    to: [{ name: 'Ada', address: 'ada@example.com' }],
    cc: [],
    bcc: [],
    replyTo: [],
    mailAccountId: await accountOf(bob),
    subject,
    textBody: body,
    snippet: body,
    isRead: true,
    isStarred: false,
    source: 'composed',
    date: DateTime.now(),
  })
  await MailDeliveryService.send(bob, draft)
  await drainBackground()
  const ada = await MailAccount.findByOrFail('emailAddress', 'ada@example.com')
  return Message.query().where('userId', ada.userId).where('subject', subject).firstOrFail()
}

const newsletterRule = {
  name: 'Newsletters',
  match: 'all',
  conditions: [{ field: 'subject', op: 'contains', value: 'weekly' }],
  actions: [{ type: 'move', folder: 'archive' }, { type: 'mark_read' }],
}

test.group('Mail rules', (group) => {
  freshMail(group)
  group.each.setup(() => () => {
    LocalAi.fake = null
  })

  test('a rule is checked before it is saved', async ({ client, assert }) => {
    await localUser()
    const empty = await api(client).post('/api/mail/rules', {
      name: 'Nothing',
      match: 'all',
      conditions: [],
      actions: [{ type: 'star' }],
    })
    empty.assertStatus(422)
    assert.equal(empty.body().error, 'Add at least one condition.')

    const strange = await api(client).post('/api/mail/rules', {
      name: 'Forward everything',
      match: 'all',
      conditions: [{ field: 'subject', op: 'contains', value: 'x' }],
      actions: [{ type: 'forward', to: 'evil@example.com' }],
    })
    strange.assertStatus(422)

    const ok = await api(client).post('/api/mail/rules', newsletterRule)
    ok.assertStatus(201)
    assert.equal(ok.body().rule.position, 1)
  })

  test('new mail that matches is filed by the rule', async ({ client, assert }) => {
    await localUser()
    await api(client).post('/api/mail/rules', newsletterRule)

    const filed = await mailFromBob('The weekly digest')
    assert.equal(filed.folder, 'archive')
    assert.isTrue(filed.isRead)

    const kept = await mailFromBob('Lunch tomorrow?')
    assert.equal(kept.folder, 'inbox')
    assert.isFalse(kept.isRead)

    const shown = await api(client).get(`/api/mail/messages/${filed.id}`)
    shown.assertBodyContains({ message: { filteredBy: { name: 'Newsletters' } } })
  })

  test('any, not contains, and stopping later rules', async ({ client, assert }) => {
    await localUser()
    await api(client).post('/api/mail/rules', {
      name: 'From Bob or urgent',
      match: 'any',
      conditions: [
        { field: 'from', op: 'contains', value: 'nobody@' },
        { field: 'subject', op: 'starts_with', value: 'URGENT' },
      ],
      actions: [{ type: 'star' }],
      stopProcessing: true,
    })
    await api(client).post('/api/mail/rules', {
      name: 'Everything else to Archive',
      match: 'all',
      conditions: [{ field: 'anywhere', op: 'not_contains', value: 'zzz-never' }],
      actions: [{ type: 'move', folder: 'archive' }],
    })

    const urgent = await mailFromBob('urgent: the boiler')
    assert.isTrue(urgent.isStarred)
    assert.equal(urgent.folder, 'inbox')

    const plain = await mailFromBob('Plain news')
    assert.isFalse(plain.isStarred)
    assert.equal(plain.folder, 'archive')
  })

  test('a local AI question decides, and only after the plain conditions', async ({
    client,
    assert,
  }) => {
    await localUser()
    const asked: string[] = []
    LocalAi.fake = (_question, email) => {
      asked.push(email.subject)
      return /sale|discount/i.test(email.body)
    }
    await api(client).post('/api/mail/rules', {
      name: 'Ads to Junk',
      match: 'all',
      conditions: [
        { field: 'from', op: 'contains', value: 'bob@' },
        { field: 'ai', question: 'Is this an advertisement?', model: 'qwen2.5-0.5b' },
      ],
      actions: [{ type: 'move', folder: 'junk' }],
    })

    const ad = await mailFromBob('Big news', 'A huge sale on everything, 50% discount!')
    assert.equal(ad.folder, 'junk')
    const note = await mailFromBob('Dinner', 'See you at eight.')
    assert.equal(note.folder, 'inbox')
    assert.deepEqual(asked, ['Big news', 'Dinner'])
  })

  test('a rule whose model is not downloaded is skipped, not stuck', async ({ client, assert }) => {
    await localUser()
    await api(client).post('/api/mail/rules', {
      name: 'Needs a model',
      match: 'all',
      conditions: [{ field: 'ai', question: 'Is this spam?', model: 'qwen3-4b' }],
      actions: [{ type: 'move', folder: 'junk' }],
    })
    const message = await mailFromBob('Anything')
    assert.equal(message.folder, 'inbox')
  })

  test('preview shows what a rule would catch, changing nothing', async ({ client, assert }) => {
    await localUser()
    await mailFromBob('The weekly digest')
    await mailFromBob('Lunch tomorrow?')
    const preview = await api(client).post('/api/mail/rules/preview', newsletterRule)
    preview.assertStatus(200)
    assert.equal(preview.body().checked, 2)
    assert.deepEqual(
      preview.body().matches.map((m: any) => m.subject),
      ['The weekly digest']
    )
    const inbox = await api(client).get('/api/mail/messages', { folder: 'inbox' })
    assert.lengthOf(inbox.body().messages, 2)
  })

  test('run now files what is already in the Inbox', async ({ client, assert }) => {
    await localUser()
    await mailFromBob('The weekly digest')
    await mailFromBob('Another weekly letter')
    const rule = await api(client).post('/api/mail/rules', newsletterRule)
    const run = await api(client).post(`/api/mail/rules/${rule.body().rule.id}/run`)
    run.assertBodyContains({ checked: 2, changed: 2 })
    const archive = await api(client).get('/api/mail/messages', { folder: 'archive' })
    assert.lengthOf(archive.body().messages, 2)
  })

  test('rules can be reordered, switched off and deleted', async ({ client, assert }) => {
    await localUser()
    const a = await api(client).post('/api/mail/rules', { ...newsletterRule, name: 'A' })
    const b = await api(client).post('/api/mail/rules', { ...newsletterRule, name: 'B' })
    const reordered = await api(client).post('/api/mail/rules/reorder', {
      ids: [b.body().rule.id, a.body().rule.id],
    })
    assert.deepEqual(
      reordered.body().rules.map((r: any) => r.name),
      ['B', 'A']
    )

    await api(client).put(`/api/mail/rules/${a.body().rule.id}`, {
      ...newsletterRule,
      name: 'A',
      enabled: false,
    })
    await api(client).delete(`/api/mail/rules/${b.body().rule.id}`)
    const message = await mailFromBob('The weekly digest')
    assert.equal(message.folder, 'inbox')
  })
})
