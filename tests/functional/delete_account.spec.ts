import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import mail from '@adonisjs/mail/services/main'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { TestBrowser } from '#tests/chat_helpers'
import { call } from '#tests/e2ee_helpers'
import { overrideConfig, recentlyConfirmed, resetDatabase } from '#tests/helpers'

const person = (name: string) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
  })

const browserOf = async (client: ApiClient, name: string) =>
  TestBrowser.open(client, await person(name))

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

test.group('Deleting an account', (g) => {
  g.each.setup(resetDatabase)
  g.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  g.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('needs a recent confirmation, then deletes the account and its sign-in links', async ({
    client,
    assert,
  }) => {
    const ada = await person('Ada')
    const refused = await call(client, ada, null, 'delete', '/settings/account')
    refused.assertStatus(403)
    assert.equal(refused.body().error, 'confirm')

    // Asking whether it could go ahead changes nothing.
    const check = await call(client, ada, null, 'delete', '/settings/account', {
      check: true,
    }).withSession(recentlyConfirmed())
    check.assertStatus(200)
    assert.isNotNull(await User.find(ada.id))

    const deleted = await call(client, ada, null, 'delete', '/settings/account').withSession(
      recentlyConfirmed()
    )
    deleted.assertStatus(200)
    assert.isNull(await User.find(ada.id))
    const links = await db.from('auth_tokens').where('email', 'ada@example.com')
    assert.lengthOf(links, 0)
  }).timeout(30_000)

  test('groups the owner had go to whoever was added first, then the vault goes', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const linus = await browserOf(client, 'Linus')
    const group = await ada.chat.start([to('Grace'), to('Linus')], null, 'Hi both')
    await grace.chat.catchUp()
    await grace.chat.send(group, 'Grace here')
    await linus.chat.catchUp()
    await linus.chat.send(group, 'Linus here')
    const pair = await ada.chat.start([to('Grace')], null, 'Just us')
    for (const browser of [grace, ada]) await browser.chat.catchUp()
    await grace.chat.send(pair, 'Hi Ada')
    for (const browser of [ada, grace, linus]) await browser.chat.catchUp()

    let progress = { done: 0, total: 0 }
    await ada.chat.leaveEverything((p) => (progress = p))
    assert.equal(progress.done, progress.total)

    await grace.chat.catchUp()
    await linus.chat.catchUp()
    const graceId = grace.chat.record(group).selfId
    const adaId = ada.chat.record(group).selfId
    assert.equal(grace.chat.group(group)!.role, 'owner')
    assert.equal(linus.chat.group(group)!.owner, graceId)
    assert.equal(linus.chat.people(group).find((p) => p.memberId === adaId)?.gone, 'left')

    // In the chat of two, Ada's mailboxes are off the board: nothing goes to her now.
    const before = grace.requests.length
    await grace.chat.send(pair, 'Still there?')
    const sent = grace.requests.slice(before).filter((r) => r.operation === 'mailbox/send')
    assert.lengthOf(sent, 0)

    // And her vault is gone.
    await assert.rejects(() => ada.anonymous('vault/read', { ...ada.chat.vault.id, after: 0 }))
  }).timeout(120_000)

  test('a vault is deleted only with its token', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const { id, token } = ada.chat.vault.id
    await assert.rejects(() => ada.anonymous('vault/remove', { id, token: `${token.slice(1)}A` }))
    await ada.anonymous('vault/read', { id, token, after: 0 })
    await ada.anonymous('vault/remove', { id, token })
    await assert.rejects(() => ada.anonymous('vault/read', { id, token, after: 0 }))
  }).timeout(30_000)
})
