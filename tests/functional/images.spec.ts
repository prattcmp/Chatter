import { randomFillSync } from 'node:crypto'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { randomBytes } from '#shared/e2ee/bytes'
import type { ChatMessage, OutgoingImage } from '#shared/chat/client'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig } from '#tests/helpers'

const person = (name: string) =>
  User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
  })

async function browserOf(client: ApiClient, name: string) {
  const browser = await TestBrowser.open(client, await person(name))
  await browser.chat.catchUp()
  return browser
}

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

const photo = (size = 200_000): OutgoingImage => ({
  bytes: randomFillSync(new Uint8Array(size)),
  mime: 'image/jpeg',
  width: 800,
  height: 600,
})

const imageOf = (browser: TestBrowser, chatId: string) =>
  browser.chat.messages(chatId).find((m) => m.payload.type === 'image') as ChatMessage

const fetches = (browser: TestBrowser) =>
  browser.requests.filter((r) => r.operation === 'blob/get').length

/** Ada starts a chat with Grace and sends her a photo. */
async function sendPhoto(client: ApiClient, setting?: 'auto' | 'ask' | 'block') {
  const ada = await browserOf(client, 'Ada')
  const grace = await browserOf(client, 'Grace')
  if (setting) await grace.chat.setImages(setting)
  const chatId = await ada.chat.start([to('Grace')], null, 'Look')
  const image = photo()
  await ada.chat.sendImage(chatId, image, 'Sunset')
  await grace.chat.catchUp()
  return { ada, grace, chatId, image }
}

test.group('Images', (group) => {
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('are fetched by themselves and kept in the vault', async ({ client, assert }) => {
    const { ada, grace, chatId, image } = await sendPhoto(client)

    const received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'saved')
    assert.equal(received.payload.body, 'Sunset')
    const loaded = await grace.chat.loadImage(chatId, received.memberId, received.payload.ref)
    assert.deepEqual(loaded?.bytes, image.bytes)

    // Uploaded once for the chat; the server only ever saw it sealed.
    assert.lengthOf(
      ada.requests.filter((r) => r.operation === 'blob/put'),
      1
    )
    const stored = await db.from('vault_blobs')
    assert.lengthOf(stored, 2) // Ada's copy and Grace's
    const sent = Buffer.from(image.bytes).toString('base64url').slice(0, 64)
    for (const { body } of [...stored, ...(await db.from('blobs'))]) {
      assert.notInclude(body, sent)
    }

    // The sender's other browser has it from the vault, without fetching.
    const adaAgain = await TestBrowser.open(client, ada.device.user, ada)
    await adaAgain.chat.catchUp()
    const own = imageOf(adaAgain, chatId)
    const ownLoaded = await adaAgain.chat.loadImage(chatId, own.memberId, own.payload.ref)
    assert.deepEqual(ownLoaded?.bytes, image.bytes)
    assert.equal(fetches(adaAgain), 0)
  })

  test('ask fetches nothing until shown, and declining erases it', async ({ client, assert }) => {
    const { grace, chatId, image } = await sendPhoto(client, 'ask')
    let received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'ask')
    assert.equal(fetches(grace), 0)

    await grace.chat.fetchImage(chatId, received.memberId, received.payload.ref)
    received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'saved')
    const loaded = await grace.chat.loadImage(chatId, received.memberId, received.payload.ref)
    assert.deepEqual(loaded?.bytes, image.bytes)

    await grace.chat.declineImage(chatId, received.memberId, received.payload.ref)
    received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'declined')
    assert.isNull(received.payload.image ?? null)
    assert.isNull(await grace.chat.loadImage(chatId, received.memberId, received.payload.ref))
    // Only Ada's own copy is left.
    assert.lengthOf(await db.from('vault_blobs'), 1)
  })

  test('block erases images without fetching them', async ({ client, assert }) => {
    const { grace, chatId } = await sendPhoto(client, 'block')
    const received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'blocked')
    assert.isNull(received.payload.image ?? null)
    assert.equal(fetches(grace), 0)
    assert.deepEqual(grace.transcript(chatId), ['Ada Full: Look'])
  })

  test('images in a chat request wait until it is accepted', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await User.query().where('id', grace.device.user.id).update({ messageRequests: 'ask' })
    const chatId = await ada.chat.start([to('Grace')], null, 'Hi')
    await ada.chat.sendImage(chatId, photo())
    await grace.chat.catchUp()
    await grace.chat.catchUp()
    assert.equal(grace.chat.record(chatId).request, 'pending')
    assert.equal(fetches(grace), 0)

    await grace.chat.acceptRequest(chatId)
    assert.equal(imageOf(grace, chatId).imageState, 'saved')
  })

  test('deleting an image erases it everywhere, vault copies included', async ({
    client,
    assert,
  }) => {
    const { ada, grace, chatId } = await sendPhoto(client)
    const sent = imageOf(ada, chatId)
    await ada.chat.deleteMessage(chatId, sent.memberId, sent.payload.ref)
    await grace.chat.catchUp()

    assert.isNull(imageOf(grace, chatId).payload.image ?? null)
    assert.lengthOf(await db.from('vault_blobs'), 0)
    const vaults = await db.from('vaults')
    for (const vault of vaults) assert.isBelow(vault.bytes, 100_000)
  })

  test('a tampered image is never shown', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const chatId = await ada.chat.start([to('Grace')], null, 'Look')
    await ada.chat.sendImage(chatId, photo())
    await db.from('blobs').update({ body: Buffer.from(randomBytes(1000)).toString('base64url') })
    await grace.chat.catchUp()

    const received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'lost')
    assert.isNull(await grace.chat.loadImage(chatId, received.memberId, received.payload.ref))
  })

  test('a chat can start with an image', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const image = photo()
    const chatId = await ada.chat.start([to('Grace')], null, '', { image, retention: 3600 })
    await grace.chat.catchUp()

    const received = imageOf(grace, chatId)
    assert.equal(received.imageState, 'saved')
    assert.equal(received.payload.ttl, 3600)
    const loaded = await grace.chat.loadImage(chatId, received.memberId, received.payload.ref)
    assert.deepEqual(loaded?.bytes, image.bytes)
    // Kept on the server no longer than the message itself.
    const [blob] = await db.from('blobs')
    assert.equal(blob.expires_on, DateTime.utc().plus({ days: 1 }).toISODate())
  })

  test('a chat whose first image fails to upload is never created', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    ada.offline = true
    await assert.rejects(() => ada.chat.start([to('Grace')], null, 'Hi', { image: photo() }))
    assert.lengthOf(ada.chat.list(), 0)
  })

  test('refuses images that are too large', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const chatId = await ada.chat.start([to('Grace')], null, 'Hi')
    await assert.rejects(
      () => ada.chat.sendImage(chatId, photo(6 * 1024 * 1024 + 1)),
      'That image is too large.'
    )
  })
})
