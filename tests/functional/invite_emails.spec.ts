import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import User from '#models/user'
import ChatInviteNotification from '#mails/chat_invite_notification'
import InviteMailService from '#services/invite_mail_service'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { TestBrowser } from '#tests/chat_helpers'
import { settle } from '#tests/e2ee_helpers'

/**
 * "<Name> is trying to chat with you" emails to addresses without an
 * account: at most 1 per hour, 3 per day and 5 per week per address (from
 * everyone combined), and none once the address opts out.
 */

async function person(email: string, fullName: string) {
  return User.create({ email, fullName, emailVerifiedAt: DateTime.now() })
}

const nobody = { address: 'nobody@example.com', label: 'nobody@example.com' }

function fakeMail(cleanup: (fn: () => void) => void) {
  const { mails } = mail.fake()
  cleanup(() => mail.restore())
  return () => mails.queued((m) => m instanceof ChatInviteNotification) as ChatInviteNotification[]
}

test.group('Invite emails / limits', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('at most 1 per hour, 3 per day and 5 per week', async ({ assert, cleanup }) => {
    const invites = fakeMail(cleanup)
    const start = DateTime.utc(2026, 12, 1, 9)
    const at = (minutes: number) =>
      InviteMailService.send('nobody@example.com', 'Ada', start.plus({ minutes }))

    assert.equal(await at(0), 'sent')
    assert.equal(await at(30), 'limited') // same hour
    assert.equal(await at(61), 'sent')
    assert.equal(await at(122), 'sent') // third today
    assert.equal(await at(240), 'limited') // fourth today
    assert.equal(await at(24 * 60 + 1), 'sent') // next day: fourth this week
    assert.equal(await at(48 * 60 + 1), 'sent') // fifth this week
    assert.equal(await at(72 * 60 + 1), 'limited') // sixth this week
    assert.equal(await at(7 * 24 * 60 + 1), 'sent') // the first one dropped out of the week

    assert.lengthOf(invites(), 6)
  })

  test('the limits are per address, from all senders combined', async ({
    client,
    assert,
    cleanup,
  }) => {
    const invites = fakeMail(cleanup)
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const bob = await TestBrowser.open(client, await person('bob@example.com', 'Bob Babbage'))
    const id = await ada.chat.start([nobody], null, 'one')
    await ada.chat.send(id, 'two')
    await bob.chat.start([nobody], null, 'three')

    assert.isTrue(await settle(() => invites().length >= 1))
    // Give any (wrongly) queued extra mail time to show up.
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(invites(), 1)
    // We don't know who it was.
    assert.equal(invites()[0].senderName, 'Someone')
  })

  test('one network can only make us email so many new addresses a day', async ({
    client,
    assert,
    cleanup,
  }) => {
    cleanup(overrideConfig('chatter.invites.emailsPerNetworkPerDay', 2))
    const invites = fakeMail(cleanup)
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    for (const address of ['one@example.com', 'two@example.com', 'three@example.com']) {
      await ada.chat.start([{ address, label: address }], null, 'hi')
    }

    assert.isTrue(await settle(() => invites().length >= 2))
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert.lengthOf(invites(), 2)
  })

  test('later messages can email again once the limits allow', async ({
    client,
    assert,
    cleanup,
  }) => {
    const invites = fakeMail(cleanup)
    const ada = await TestBrowser.open(client, await person('ada@example.com', 'Ada Lovelace'))
    const id = await ada.chat.start([nobody], null, 'first')
    assert.isTrue(await settle(() => invites().length === 1))

    // An hour passes (moving the record back is the same as waiting).
    await db
      .from('invite_emails')
      .update({ sent_at: sqlTime(DateTime.utc().minus({ minutes: 61 })) })
    await ada.chat.send(id, 'second')
    assert.isTrue(await settle(() => invites().length === 2))
  })

  test('addresses are stored only as a keyed hash', async ({ assert, cleanup }) => {
    fakeMail(cleanup)
    await InviteMailService.send('nobody@example.com', 'Ada')
    const rows = await db.from('invite_emails')
    assert.lengthOf(rows, 1)
    assert.match(rows[0].email_key, /^[0-9a-f]{64}$/)
    assert.notInclude(JSON.stringify(rows), 'nobody')
  })
})

test.group('Invite emails / opting out', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))

  test('the email links to a page that stops them, without the address in it', async ({
    assert,
    cleanup,
  }) => {
    const invites = fakeMail(cleanup)
    await InviteMailService.send('nobody@example.com', 'Ada')
    const [invite] = invites()
    const key = InviteMailService.emailKey('nobody@example.com')
    assert.equal(invite.optOut.stopUrl, InviteMailService.stopUrl('nobody@example.com'))
    assert.include(invite.optOut.stopUrl, `/invites/stop/${key}`)
    assert.notInclude(invite.optOut.stopUrl, 'nobody')
    assert.equal(invite.optOut.oneClickUrl, `${invite.optOut.stopUrl}/one-click`)
  })

  test('opening the link changes nothing; the button stops the emails', async ({
    client,
    assert,
    cleanup,
  }) => {
    const invites = fakeMail(cleanup)
    const key = InviteMailService.emailKey('nobody@example.com')

    const page = await client.get(`/invites/stop/${key}`).accept('json')
    page.assertStatus(200)
    assert.isFalse(page.body().stopped)
    assert.isFalse(await InviteMailService.isStopped(key))

    const stop = await client.post(`/invites/stop/${key}`).withCsrfToken().redirects(0)
    stop.assertStatus(302)
    assert.isTrue(await InviteMailService.isStopped(key))

    assert.equal(await InviteMailService.send('nobody@example.com', 'Ada'), 'opted_out')
    assert.lengthOf(invites(), 0)
    // However the address is written.
    assert.equal(await InviteMailService.send(' Nobody@Example.com', 'Bob'), 'opted_out')
  })

  test('they can be turned back on', async ({ client, assert, cleanup }) => {
    const invites = fakeMail(cleanup)
    const key = InviteMailService.emailKey('nobody@example.com')
    await InviteMailService.stop(key)

    const resume = await client.post(`/invites/stop/${key}/resume`).withCsrfToken().redirects(0)
    resume.assertStatus(302)
    assert.equal(await InviteMailService.send('nobody@example.com', 'Ada'), 'sent')
    assert.lengthOf(invites(), 1)
  })

  test("mail apps' one-click unsubscribe works without a session or CSRF token", async ({
    client,
    assert,
  }) => {
    const key = InviteMailService.emailKey('nobody@example.com')
    const response = await client
      .post(`/invites/stop/${key}/one-click`)
      .form({ 'List-Unsubscribe': 'One-Click' })
    response.assertStatus(204)
    assert.isTrue(await InviteMailService.isStopped(key))
  })

  test('the page form still needs a CSRF token', async ({ client, assert }) => {
    const key = InviteMailService.emailKey('nobody@example.com')
    // Shield bounces it back (a redirect with an error), and nothing changes.
    await client.post(`/invites/stop/${key}`).redirects(0)
    assert.isFalse(await InviteMailService.isStopped(key))
  })

  test('anything but a key is not found', async ({ client }) => {
    const response = await client.get('/invites/stop/nobody@example.com')
    response.assertStatus(404)
  })
})
