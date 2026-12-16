import { randomFillSync } from 'node:crypto'
import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import type { ChatMessage, OutgoingVideo } from '#shared/chat/client'
import { VIDEO_CHUNK } from '#shared/chat/protocol'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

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

/** Two parts of video (one full, one not), and a poster. */
const clip = (): OutgoingVideo => ({
  bytes: randomFillSync(new Uint8Array(VIDEO_CHUNK + 50_000)),
  poster: randomFillSync(new Uint8Array(20_000)),
  width: 1280,
  height: 720,
  duration: 12.5,
})

const videoOf = (browser: TestBrowser, chatId: string) =>
  browser.chat.messages(chatId).find((m) => m.payload.type === 'video') as ChatMessage

const count = (browser: TestBrowser, operation: string) =>
  browser.requests.filter((r) => r.operation === operation).length

const joined = (chunks: Uint8Array[]) => Buffer.concat(chunks.map((c) => Buffer.from(c)))

/** Ada starts a chat with Grace and sends her a video, the way the page does. */
async function sendClip(client: ApiClient, setting?: 'auto' | 'ask' | 'block') {
  const ada = await browserOf(client, 'Ada')
  const grace = await browserOf(client, 'Grace')
  if (setting) await grace.chat.setImages(setting)
  const chatId = await ada.chat.start([to('Grace')], null, 'Look')
  const video = clip()
  const upload = await ada.chat.reserveVideo(chatId, video, 'Waves')
  const progress: string[] = []
  await ada.chat.uploadVideo(upload, (done, total) => progress.push(`${done}/${total}`))
  await ada.chat.sendVideo(upload)
  await grace.chat.catchUp()
  return { ada, grace, chatId, video, upload, progress }
}

/** What the page does for a video the setting says to fetch. */
async function fetchWaiting(browser: TestBrowser) {
  for (const { payload, memberId } of browser.chat.videosToFetch()) {
    const outcome = await browser.chat.downloadVideo(payload.chatId, memberId, payload.ref)
    await browser.chat.finishVideo(payload.chatId, memberId, payload.ref, outcome)
  }
}

test.group('Videos', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('go up in parts for one pass, are kept in the vault, and deleted from both', async ({
    client,
    assert,
  }) => {
    const { ada, grace, chatId, video, progress } = await sendClip(client)
    assert.equal(count(ada, 'blob/put'), 1)
    assert.equal(count(ada, 'blob/part'), 2)
    assert.deepEqual(progress.at(-1), '3/3')

    let received = videoOf(grace, chatId)
    assert.equal(received.payload.body, 'Waves')
    assert.isUndefined(received.imageState) // fetched by the page, outside the lock
    assert.lengthOf(grace.chat.videosToFetch(), 1)
    await fetchWaiting(grace)
    received = videoOf(grace, chatId)
    assert.equal(received.imageState, 'saved')
    assert.lengthOf(grace.chat.videosToFetch(), 0)

    const { memberId, payload } = received
    const loaded = await grace.chat.loadVideo(chatId, memberId, payload.ref)
    assert.deepEqual(joined(loaded!.chunks), Buffer.from(video.bytes))
    const poster = await grace.chat.loadPoster(chatId, memberId, payload.ref)
    assert.deepEqual(Buffer.from(poster!), Buffer.from(video.poster))

    // The server only ever saw it sealed.
    const sent = Buffer.from(video.bytes.subarray(1000, 1100)).toString('base64url')
    for (const { body } of [
      ...(await db.from('blobs')),
      ...(await db.from('blob_parts')),
      ...(await db.from('vault_blobs')),
    ]) {
      assert.notInclude(body, sent)
    }
    // Three parts each for Ada and Grace.
    assert.lengthOf(await db.from('vault_blobs'), 6)

    // Ada's other browser plays her own copy without fetching it.
    const adaAgain = await TestBrowser.open(client, ada.device.user, ada)
    await adaAgain.chat.catchUp()
    const own = videoOf(adaAgain, chatId)
    const ownLoaded = await adaAgain.chat.loadVideo(chatId, own.memberId, own.payload.ref)
    assert.deepEqual(joined(ownLoaded!.chunks), Buffer.from(video.bytes))
    assert.equal(count(adaAgain, 'blob/get'), 0)

    // Deleting it takes its parts out of both vaults.
    const sentVideo = videoOf(ada, chatId)
    await ada.chat.deleteMessage(chatId, sentVideo.memberId, sentVideo.payload.ref)
    await grace.chat.catchUp()
    assert.isTrue(!videoOf(grace, chatId)?.payload.video)
    assert.lengthOf(await db.from('vault_blobs'), 0)
  }).timeout(60_000)

  test('a retried upload sends only the missing parts; a tampered part leaves it lost', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const chatId = await ada.chat.start([to('Grace')], null, 'Look')
    const upload = await ada.chat.reserveVideo(chatId, clip())
    await assert.rejects(() => ada.chat.sendVideo(upload), "The video isn't uploaded yet.")

    // Stopped after the first part, as when the connection drops.
    const stop = new AbortController()
    await assert.rejects(() =>
      ada.chat.uploadVideo(upload, (done) => done >= 2 && stop.abort(), stop.signal)
    )
    assert.equal(count(ada, 'blob/part'), 1)
    assert.equal(count(ada, 'vault/blob/put'), 2) // the poster and part 1

    await ada.chat.uploadVideo(upload)
    assert.equal(count(ada, 'blob/part'), 2)
    assert.equal(count(ada, 'vault/blob/put'), 3)
    await ada.chat.sendVideo(upload)
    assert.equal(videoOf(ada, chatId).imageState, 'saved')

    // A tampered part leaves the video lost, not wrong.
    await grace.chat.catchUp()
    await db.from('blob_parts').where('idx', 2).update({ body: 'AAAA' })
    await fetchWaiting(grace)
    const received = videoOf(grace, chatId)
    assert.equal(received.imageState, 'lost')
    assert.isNull(await grace.chat.loadVideo(chatId, received.memberId, received.payload.ref))
  }).timeout(60_000)

  test('block erases videos unfetched; ask fetches nothing until asked, and declining erases', async ({
    client,
    assert,
  }) => {
    const { ada, grace, chatId } = await sendClip(client, 'ask')
    const linus = await browserOf(client, 'Linus')
    await linus.chat.setImages('block')
    const other = await ada.chat.start([to('Linus')], null, 'Look')
    const upload = await ada.chat.reserveVideo(other, clip(), 'Waves')
    await ada.chat.uploadVideo(upload)
    await ada.chat.sendVideo(upload)
    await linus.chat.catchUp()
    const blocked = videoOf(linus, other)
    assert.equal(blocked.imageState, 'blocked')
    assert.isNull(blocked.payload.video ?? null)
    assert.equal(count(linus, 'blob/get'), 0)

    let received = videoOf(grace, chatId)
    assert.equal(received.imageState, 'ask')
    assert.lengthOf(grace.chat.videosToFetch(), 0)
    assert.equal(count(grace, 'blob/get'), 0)

    await grace.chat.declineVideo(chatId, received.memberId, received.payload.ref)
    received = videoOf(grace, chatId)
    assert.equal(received.imageState, 'declined')
    assert.isNull(received.payload.video ?? null)
    assert.equal(count(grace, 'blob/get'), 0)
  }).timeout(60_000)

  test('a chat can start with a video; nobody hears of it until it is sent', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const video = clip()
    const chatId = await ada.chat.start([to('Grace')], null, 'Waves', { video: true })
    assert.lengthOf(ada.chat.messages(chatId), 0)
    // Re-encoding and uploading take a while: no empty invitation meanwhile.
    await ada.chat.catchUp()
    assert.equal(count(ada, 'door/invite'), 0)
    await grace.chat.catchUp()
    assert.isFalse(grace.chat.list().some((c) => c.record.chatId === chatId))

    const upload = await ada.chat.reserveVideo(chatId, video, 'Waves')
    await ada.chat.uploadVideo(upload)
    await ada.chat.sendVideo(upload)
    assert.equal(count(ada, 'door/invite'), 1)

    await grace.chat.catchUp()
    // The caption came once, on the video, inside the invitation.
    const messages = grace.chat.messages(chatId)
    assert.deepEqual(
      messages.map((m) => [m.payload.type, m.payload.body]),
      [['video', 'Waves']]
    )
    await fetchWaiting(grace)
    const received = videoOf(grace, chatId)
    const loaded = await grace.chat.loadVideo(chatId, received.memberId, received.payload.ref)
    assert.deepEqual(joined(loaded!.chunks), Buffer.from(video.bytes))
  })

  test('a chat started with a video waits as a request, then fetches it', async ({
    client,
    assert,
  }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    await User.query().where('id', grace.device.user.id).update({ messageRequests: 'ask' })
    const chatId = await ada.chat.start([to('Grace')], null, '', { video: true })
    const upload = await ada.chat.reserveVideo(chatId, clip())
    await ada.chat.uploadVideo(upload)
    await ada.chat.sendVideo(upload)
    await grace.chat.catchUp()
    await grace.chat.catchUp()

    assert.equal(grace.chat.record(chatId).request, 'pending')
    assert.lengthOf(grace.chat.videosToFetch(), 0) // not from a chat we haven't accepted
    await grace.chat.acceptRequest(chatId)
    await fetchWaiting(grace)
    assert.equal(videoOf(grace, chatId).imageState, 'saved')
    assert.equal(videoOf(grace, chatId).payload.body, '')
  })
})
