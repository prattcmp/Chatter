import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { fromB64, toB64 } from '#shared/e2ee/bytes'
import { generateIdentity, sameIdentity } from '#shared/e2ee/keys'
import { safetyNumber } from '#shared/e2ee/safety_number'
import {
  type ChatPayload,
  type Invitation,
  applyEntry,
  boxEntry,
  chatIdentity,
  chatKeys,
  checkInvitation,
  cleanName,
  createCharter,
  joinEntry,
  membersOf,
  newChatSecret,
  newRef,
  openBytes,
  openItem,
  openVaultBlob,
  sealBytes,
  sealItem,
  sealVaultBlob,
  vaultKeys,
  verifyCharter,
  RETENTION_SECONDS,
  checkPayload,
  isGone,
  MAX_VIDEO_BYTES,
  VIDEO_CHUNK,
  newVideoKey,
  openPart,
  sealPart,
  videoChunks,
  PEEK_B64_LENGTH,
  PEEK_PLAINTEXT,
  PEEK_TEXT_LENGTH,
  newPeekKeys,
  openPeek,
  peekEntry,
  peekOf,
  randomPeek,
  sealPeek,
  type ControlAct,
  type ControlEntry,
  applyControl,
  controlEntry,
  initialGroup,
  isGroup,
  successorOf,
  MAX_PHOTO_BYTES,
  boardKeys,
  nextBoardSecret,
  rotatorOf,
} from '#shared/chat/protocol'
import { AUDIO_BITS, planVideo } from '#shared/chat/video_plan'

const newBox = () => ({ id: newRef(), send: newRef() })

function newChat(invited = 2) {
  const ada = generateIdentity()
  const secret = newChatSecret()
  const { chatId } = chatKeys(secret)
  const self = chatIdentity(ada.secrets, chatId)
  return { ada, secret, chatId, self, ...createCharter(chatId, self, invited) }
}

test.group('Chat protocol', () => {
  test('one person has unrelated identities in two chats, the same on each browser', ({
    assert,
  }) => {
    const ada = generateIdentity()
    const grace = generateIdentity()
    const [one, two] = [newRef(), newRef()]
    const first = chatIdentity(ada.secrets, one).public
    const second = chatIdentity(ada.secrets, two).public
    // (Signatures are randomized; the keys are what must match.)
    assert.isTrue(sameIdentity(chatIdentity(ada.secrets, one).public, first))
    for (const key of ['sig', 'dh', 'pq'] as const) {
      assert.equal(new Set([first[key], second[key], ada.public[key]]).size, 3)
    }
    assert.notEqual(
      safetyNumber(first, chatIdentity(grace.secrets, one).public),
      safetyNumber(second, chatIdentity(grace.secrets, two).public)
    )
    assert.deepEqual(vaultKeys(ada.secrets), vaultKeys(ada.secrets))
    assert.notEqual(vaultKeys(ada.secrets).id, vaultKeys(grace.secrets).id)
  }).timeout(10_000)

  test("only the person invited can take a place, and can't be replaced", ({ assert }) => {
    const { chatId, charter, invitees } = newChat()
    const members = membersOf(charter)
    const grace = generateIdentity()
    const mallory = generateIdentity()
    const [forGrace, forMallory] = invitees
    const apply = (entry: Parameters<typeof applyEntry>[3]) =>
      applyEntry(chatId, charter, members, entry)

    // Mallory is a member too, but her join key only fits her own place.
    assert.isFalse(apply(joinEntry(chatId, forGrace.memberId, mallory.public, forMallory.joinKey)))
    const real = joinEntry(chatId, forGrace.memberId, grace.public, forGrace.joinKey)
    assert.isFalse(apply({ ...real, identity: mallory.public }))
    assert.isTrue(apply(real))
    assert.isFalse(apply(joinEntry(chatId, forGrace.memberId, mallory.public, forGrace.joinKey)))
    assert.deepEqual(members[1].identity, grace.public)
    // Nor does an entry work in another chat.
    assert.isFalse(applyEntry(newRef(), charter, membersOf(charter), real))
  }).timeout(10_000)

  test('mailboxes need their owner, and stay removed', ({ assert }) => {
    const { chatId, charter, self } = newChat()
    const members = membersOf(charter)
    const { memberId } = charter.creator
    const apply = (entry: Parameters<typeof applyEntry>[3]) =>
      applyEntry(chatId, charter, members, entry)
    const box = newBox()
    const added = boxEntry(chatId, memberId, self.secrets, box)

    assert.isFalse(apply(boxEntry(chatId, memberId, generateIdentity().secrets, box)))
    assert.isFalse(apply({ ...added, box: { ...box, send: newRef() } }))
    assert.isTrue(apply(added))
    assert.isFalse(apply({ ...added, removed: true }))
    assert.isTrue(apply(boxEntry(chatId, memberId, self.secrets, box, true)))
    assert.isFalse(apply(added))
    assert.lengthOf(members[0].boxes, 0)
    assert.isFalse(apply({ type: 'box', memberId } as never))
    assert.isFalse(apply(null as never))
  }).timeout(10_000)

  test('a charter is only good for its chat, creator and member list', ({ assert }) => {
    const { chatId, charter, self } = newChat()
    verifyCharter(chatId, charter, self.public)
    assert.throws(() => verifyCharter(newRef(), charter, self.public))
    assert.throws(() => verifyCharter(chatId, charter, generateIdentity().public))
    const fewer = { ...charter, invited: charter.invited.slice(1) }
    assert.throws(() => verifyCharter(chatId, fewer, self.public))
  }).timeout(10_000)

  test('an invitation must fit together', ({ assert }) => {
    const { chatId, secret, charter, self, invitees } = newChat()
    const message: ChatPayload = {
      v: 1,
      type: 'text',
      chatId,
      ref: newRef(),
      sentAt: new Date().toISOString(),
      body: 'hi',
      ttl: null,
      name: 'Ace',
      card: null,
    }
    const invitation: Invitation = {
      v: 1,
      type: 'invite',
      secret: toB64(secret),
      charter,
      ...invitees[0],
      box: boxEntry(chatId, charter.creator.memberId, self.secrets, newBox()),
      messages: [message],
    }
    const opened = checkInvitation(invitation, self.public)
    assert.equal(opened.keys.chatId, chatId)
    assert.deepEqual(opened.messages, [message])

    const bad = (patch: object) => () => checkInvitation({ ...invitation, ...patch }, self.public)
    assert.throws(bad({ secret: toB64(newChatSecret()) }))
    assert.throws(bad({ joinKey: invitees[1].joinKey }))
    assert.throws(bad({ messages: [{ ...message, chatId: newRef() }] }))
    assert.throws(() => checkInvitation(invitation, generateIdentity().public))
  }).timeout(10_000)

  test('messages say how long they last, and deletes name one message', ({ assert }) => {
    const chatId = newRef()
    const base = { v: 1, type: 'text', chatId, ref: newRef(), body: 'hi', name: 'Ace', card: null }
    const check = (patch: object) =>
      checkPayload({ ...base, sentAt: new Date().toISOString(), ...patch }, chatId)

    assert.isNull(check({}).ttl) // from before messages could disappear
    for (const ttl of [null, ...RETENTION_SECONDS]) assert.equal(check({ ttl }).ttl, ttl)
    for (const ttl of [0, -60, 1.5, '60', 366 * 86400]) assert.throws(() => check({ ttl }))
    assert.isNull(check({ type: 'name', ttl: 60 }).ttl)

    const ref = newRef()
    assert.equal(check({ type: 'delete', body: ref }).body, ref)
    assert.throws(() => check({ type: 'delete', body: `${ref} ${ref}` }))
    assert.throws(() => check({ type: 'delete', body: '' }))

    const sentAt = new Date(Date.now() - 61_000).toISOString()
    assert.isTrue(isGone(check({ sentAt, ttl: 60 })))
    assert.isFalse(isGone(check({ sentAt, ttl: 3600 })))
    assert.isFalse(isGone(check({ sentAt })))
    assert.isTrue(isGone(check({ body: '' })))
  })

  test('sealed items are tied to their place and hide their length', async ({ assert }) => {
    const key = newChatSecret()
    const short = await sealItem(key, 'a', { text: 'x' })
    const longer = await sealItem(key, 'a', { text: 'x'.repeat(60) })
    assert.equal(short.length, longer.length)
    assert.deepEqual(await openItem(key, 'a', short), { text: 'x' })
    await assert.rejects(() => openItem(key, 'b', short))
    await assert.rejects(() => openItem(newChatSecret(), 'a', short))
  })

  test('image messages carry a well-formed key, or none once erased', ({ assert }) => {
    const chatId = newRef()
    const image = {
      id: newRef(),
      token: toB64(newChatSecret()),
      key: toB64(newChatSecret()),
      hash: toB64(newChatSecret()),
      mime: 'image/jpeg',
      width: 800,
      height: 600,
      bytes: 1000,
    }
    const base = { v: 1, type: 'image', chatId, ref: newRef(), body: '', name: 'Ace', card: null }
    const check = (patch: object) =>
      checkPayload({ ...base, sentAt: new Date().toISOString(), image, ...patch }, chatId)

    assert.deepEqual(check({}).image, image)
    assert.equal(check({ ttl: 60 }).ttl, 60)
    assert.isFalse(isGone(check({})))
    assert.isTrue(isGone(check({ image: null })))
    assert.isFalse(isGone(check({ image: null, body: 'caption' })))
    const extra = check({ image: { ...image, url: 'https://evil.example' } }).image
    assert.notProperty(extra, 'url')
    for (const patch of [
      { mime: 'image/svg+xml' },
      { width: 0 },
      { height: 1.5 },
      { bytes: 7 * 1024 * 1024 },
      { key: 'short' },
      { token: '!'.repeat(43) },
    ]) {
      assert.throws(() => check({ image: { ...image, ...patch } }))
    }
    // Texts never pick up an image.
    assert.notProperty(check({ type: 'text', body: 'hi' }), 'image')
  })

  test('images open only with their key and hash, and hide their size', async ({ assert }) => {
    const photo = new Uint8Array(1000).fill(7)
    const { key, hash, sealed } = await sealBytes(photo)
    assert.deepEqual(await openBytes(key, hash, sealed), photo)
    const smaller = await sealBytes(photo.slice(0, 10))
    assert.equal(smaller.sealed.length, sealed.length)

    const changed = sealed.slice()
    changed[20] ^= 1
    await assert.rejects(() => openBytes(key, hash, changed), 'Image was changed')
    await assert.rejects(() => openBytes(toB64(newChatSecret()), hash, sealed))

    const vaultKey = newChatSecret()
    const kept = await sealVaultBlob(vaultKey, 'a', photo)
    assert.deepEqual(await openVaultBlob(vaultKey, 'a', kept), photo)
    await assert.rejects(() => openVaultBlob(vaultKey, 'b', kept))
  })

  test('video messages carry a hash for each part, as many as their size needs', ({ assert }) => {
    const chatId = newRef()
    const hash = () => toB64(newChatSecret())
    const video = {
      id: newRef(),
      token: toB64(newChatSecret()),
      key: toB64(newChatSecret()),
      // The poster, then 9 MB in three parts.
      parts: [hash(), hash(), hash(), hash()],
      mime: 'video/mp4',
      width: 1920,
      height: 1080,
      duration: 61.5,
      bytes: 9 * 1024 * 1024,
    }
    const base = { v: 1, type: 'video', chatId, ref: newRef(), body: '', name: 'Ace', card: null }
    const check = (patch: object) =>
      checkPayload({ ...base, sentAt: new Date().toISOString(), video, ...patch }, chatId)

    assert.deepEqual(check({}).video, video)
    assert.isFalse(isGone(check({})))
    assert.isTrue(isGone(check({ video: null })))
    assert.isFalse(isGone(check({ video: null, body: 'caption' })))
    assert.notProperty(check({ video: { ...video, url: 'https://evil.example' } }).video, 'url')
    for (const patch of [
      { mime: 'video/quicktime' },
      { parts: video.parts.slice(1) }, // one part short of its size
      { parts: [...video.parts, hash()] },
      { parts: ['short', ...video.parts.slice(1)] },
      { duration: 0 },
      { duration: 7 * 60 * 60 },
      { bytes: MAX_VIDEO_BYTES + 1 },
      { width: 0 },
    ]) {
      assert.throws(() => check({ video: { ...video, ...patch } }))
    }
    assert.notProperty(check({ type: 'text', body: 'hi' }), 'video')
  })

  test('video parts open only in their place, with their key and hash', async ({ assert }) => {
    const key = newVideoKey()
    const clip = new Uint8Array(VIDEO_CHUNK + 1000).map((_, i) => i % 251)
    const chunks = videoChunks(clip)
    assert.lengthOf(chunks, 2)
    const total = 1 + chunks.length
    const sealed = await Promise.all(chunks.map((c, i) => sealPart(key, i + 1, total, c)))
    for (const [i, { hash, sealed: bytes }] of sealed.entries()) {
      assert.deepEqual(await openPart(key, hash, i + 1, total, bytes), chunks[i])
    }
    // Sealing again gives the same bytes, so a retried upload is the same upload.
    const again = await sealPart(key, 1, total, chunks[0])
    assert.equal(again.hash, sealed[0].hash)

    const [first, second] = sealed
    // Swapped, or the video cut short (fewer parts), or another key: refused.
    await assert.rejects(() => openPart(key, first.hash, 2, total, first.sealed))
    await assert.rejects(() => openPart(key, first.hash, 1, total - 1, first.sealed))
    await assert.rejects(() => openPart(newVideoKey(), first.hash, 1, total, first.sealed))
    await assert.rejects(
      () => openPart(key, first.hash, 1, total, second.sealed),
      'Video was changed'
    )
    // The last part's exact size is hidden.
    const shorter = await sealPart(key, 2, total, chunks[1].slice(0, 10))
    assert.equal(shorter.sealed.length, second.sealed.length)
  })

  test('a video is planned to fit, however big the picked file was', ({ assert }) => {
    const size = (plan: NonNullable<ReturnType<typeof planVideo>>, seconds: number) =>
      ((plan.bitrate + AUDIO_BITS) * seconds) / 8
    // Ten minutes of 4K: smaller, and under the limit with room to spare.
    const tenMinutes = planVideo(600, 3840, 2160, true)!
    assert.isAtMost(Math.max(tenMinutes.width, tenMinutes.height), 1920)
    assert.isBelow(size(tenMinutes, 600), MAX_VIDEO_BYTES)
    // A short clip gets the best bitrate at 1080p.
    assert.deepEqual(planVideo(30, 3840, 2160, true), {
      width: 1920,
      height: 1080,
      bitrate: 4_000_000,
    })
    // Portrait stays portrait, with even sides.
    const portrait = planVideo(30, 1080, 1920, true)!
    assert.deepEqual([portrait.width, portrait.height], [1080, 1920])
    // A small clip isn't made bigger, or given a 1080p bitrate.
    const small = planVideo(30, 640, 360, false)!
    assert.deepEqual([small.width, small.height], [640, 360])
    assert.isAtMost(small.bitrate, 1_200_000)
    // Long ones step down in size before they're refused.
    const fortyMinutes = planVideo(40 * 60, 1920, 1080, true)!
    assert.isBelow(fortyMinutes.width, 1920)
    assert.isBelow(size(fortyMinutes, 40 * 60), MAX_VIDEO_BYTES)
    assert.isNull(planVideo(3 * 60 * 60, 1920, 1080, true))
    assert.isNull(planVideo(0, 1920, 1080, true))
  })

  test('names are one visible line of at most 50 characters', ({ assert }) => {
    assert.equal(cleanName('  Ada\n\t Lovelace '), 'Ada Lovelace')
    assert.equal(cleanName('Gra​ce‮ecarg\u0007'), 'Graceecarg')
    assert.equal(cleanName('José 李 🎉'), 'José 李 🎉')
    assert.lengthOf([...cleanName('🎉'.repeat(80))], 50)
    assert.equal(cleanName('​ ‮'), '')
    assert.equal(cleanName({ name: 'x' }), '')
  })
})

test.group('Notification previews', () => {
  /** A chat with Ada (the creator) and Grace, and one mailbox each. */
  function twoPeople() {
    const chat = newChat(1)
    const grace = chatIdentity(generateIdentity().secrets, chat.chatId)
    const members = membersOf(chat.charter)
    const [ada, place] = members
    const apply = (entry: Parameters<typeof applyEntry>[3]) =>
      applyEntry(chat.chatId, chat.charter, members, entry)
    const [invitee] = chat.invitees
    apply(joinEntry(chat.chatId, place.memberId, grace.public, invitee.joinKey))
    const adaBox = newBox()
    const graceBox = newBox()
    apply(boxEntry(chat.chatId, ada.memberId, chat.self.secrets, adaBox))
    apply(boxEntry(chat.chatId, place.memberId, grace.secrets, graceBox))
    return { ...chat, members, apply, ada, place, grace, adaBox, graceBox }
  }

  const textPayload = (body: string, type: ChatPayload['type'] = 'text') =>
    ({ type, body, ref: newRef() }) as ChatPayload

  test("a mailbox's peek key needs its owner, and a newer one replaces it", ({ assert }) => {
    const { chatId, apply, members, ada, place, self, grace, adaBox, graceBox } = twoPeople()
    const first = newPeekKeys()
    const entry = peekEntry(chatId, ada.memberId, self.secrets, adaBox.id, first.key, 0)

    // Not Grace's to list, not for a mailbox Ada doesn't have, and not changed on the way.
    assert.isFalse(apply(peekEntry(chatId, ada.memberId, grace.secrets, adaBox.id, first.key, 0)))
    assert.isFalse(apply(peekEntry(chatId, ada.memberId, self.secrets, graceBox.id, first.key, 0)))
    assert.isFalse(apply({ ...entry, key: newPeekKeys().key }))
    assert.isTrue(apply(entry))
    assert.deepEqual(members[0].peeks, { [adaBox.id]: { key: first.key, n: 0 } })

    // Replayed or older: ignored. Newer: replaces it.
    assert.isFalse(apply(entry))
    const second = newPeekKeys()
    assert.isTrue(apply(peekEntry(chatId, ada.memberId, self.secrets, adaBox.id, second.key, 1)))
    assert.isFalse(apply(entry))
    assert.equal(members[0].peeks?.[adaBox.id].key, second.key)

    // Goes with its mailbox.
    assert.isTrue(apply(boxEntry(chatId, ada.memberId, self.secrets, adaBox, true)))
    assert.deepEqual(members[0].peeks, {})
    assert.isUndefined(place.peeks)
  }).timeout(10_000)

  test('only the phone behind the mailbox can open a preview, from its sender', async ({
    assert,
  }) => {
    const { ada, place, self, grace, graceBox } = twoPeople()
    const keys = newPeekKeys()
    const identities: Record<string, Uint8Array> = {
      [ada.memberId]: fromB64(self.public.sig),
      [place.memberId]: fromB64(grace.public.sig),
    }
    const identityOf = (memberId: string) => identities[memberId]
    const ref = newRef()
    const content = peekOf(textPayload('Lunch at noon?'))
    const sender = { memberId: ada.memberId, secrets: self.secrets }
    const peek = await sealPeek(keys.key, graceBox.id, ref, sender, content)

    assert.lengthOf(peek, PEEK_B64_LENGTH)
    assert.lengthOf(randomPeek(), PEEK_B64_LENGTH)
    const opened = await openPeek(keys.secret, graceBox.id, ref, peek, identityOf)
    assert.deepEqual(opened, { ...content, m: ada.memberId, s: opened.s })

    // Another key, message or mailbox can't open it.
    await assert.rejects(() => openPeek(newPeekKeys().secret, graceBox.id, ref, peek, identityOf))
    await assert.rejects(() => openPeek(keys.secret, graceBox.id, newRef(), peek, identityOf))
    await assert.rejects(() => openPeek(keys.secret, newRef(), ref, peek, identityOf), /signed/)
    await assert.rejects(() => openPeek(keys.secret, graceBox.id, ref, randomPeek(), identityOf))

    // Grace can't make one that looks like it's from Ada, nor can someone outside the chat.
    const forged = { memberId: ada.memberId, secrets: grace.secrets }
    const fake = await sealPeek(keys.key, graceBox.id, ref, forged, content)
    await assert.rejects(() => openPeek(keys.secret, graceBox.id, ref, fake, identityOf), /signed/)
    const stranger = { memberId: newRef(), secrets: generateIdentity().secrets }
    const outside = await sealPeek(keys.key, graceBox.id, ref, stranger, content)
    await assert.rejects(
      () => openPeek(keys.secret, graceBox.id, ref, outside, identityOf),
      /signed/
    )
  }).timeout(10_000)

  test('a preview fits whatever the message, and says what it is', ({ assert }) => {
    assert.equal(peekOf(textPayload('  Two\n\nlines  ')).t, 'Two lines')
    assert.equal(peekOf(textPayload('', 'image')).t, 'Photo')
    assert.equal(peekOf(textPayload('Look', 'video')).t, 'Video: Look')

    const long = peekOf(textPayload('word '.repeat(100))).t
    assert.lengthOf([...long], PEEK_TEXT_LENGTH)
    assert.isTrue(long.endsWith('…'))

    // Wide characters and escapes shorten it further, to fit the fixed size.
    for (const body of ['🎉'.repeat(200), '"'.repeat(200), '\u0001'.repeat(200)]) {
      const { t, r } = peekOf(textPayload(body))
      const json = JSON.stringify({ m: newRef(), t, r, s: 'x'.repeat(86) })
      assert.isBelow(new TextEncoder().encode(json).length, PEEK_PLAINTEXT)
      assert.isTrue(t.endsWith('…'))
    }
  })

  test('the iOS extension reads the same format (test vector)', async ({ assert }) => {
    const vector = JSON.parse(
      await readFile(new URL('../../fixtures/peek_vector.json', import.meta.url), 'utf8')
    )
    const identityOf = (memberId: string) =>
      memberId === vector.member.id ? fromB64(vector.member.key) : undefined
    const opened = await openPeek(
      vector.keys.secret,
      vector.box,
      vector.ref,
      vector.peek,
      identityOf
    )
    assert.deepEqual({ t: opened.t, r: opened.r, m: opened.m }, vector.expected)
  })
})

test.group('Group chats', () => {
  /** Ada's group with Grace, Linus and Mallory, everyone joined. */
  function newGroup() {
    const chat = newChat(3)
    const { chatId, charter, invitees, self } = chat
    const members = membersOf(charter)
    const people = { ada: { memberId: charter.creator.memberId, secrets: self.secrets } }
    const named = ['grace', 'linus', 'mallory'] as const
    const others = Object.fromEntries(
      invitees.map((invitee, index) => {
        const identity = generateIdentity()
        must(
          applyEntry(
            chatId,
            charter,
            members,
            joinEntry(chatId, invitee.memberId, identity.public, invitee.joinKey)
          )
        )
        return [named[index], { memberId: invitee.memberId, secrets: identity.secrets }]
      })
    ) as Record<(typeof named)[number], { memberId: string; secrets: typeof self.secrets }>
    const group = initialGroup(charter)
    const all = { ...people, ...others }
    /** `who` makes the next change. */
    const act = (who: keyof typeof all, what: ControlAct, target?: keyof typeof all, n?: number) =>
      applyControl(
        chatId,
        charter,
        members,
        group,
        controlEntry(
          chatId,
          all[who].memberId,
          all[who].secrets,
          n ?? group.n + 1,
          what,
          target ? all[target].memberId : ''
        )
      )
    return { ...chat, members, group, all, act }
  }

  function must(ok: boolean) {
    if (!ok) throw new Error('Setup failed')
  }

  test('only chats of three or more are groups, started by their owner', ({ assert }) => {
    assert.isFalse(isGroup(newChat(1).charter))
    const { group, all, charter } = newGroup()
    assert.isTrue(isGroup(charter))
    assert.equal(group.owner, all.ada.memberId)
    assert.deepEqual(group.admins, [])
  }).timeout(10_000)

  test('the owner makes admins, and only the owner', ({ assert }) => {
    const { group, all, act } = newGroup()
    assert.isFalse(act('grace', 'admin', 'linus'))
    assert.isTrue(act('ada', 'admin', 'grace'))
    assert.deepEqual(group.admins, [all.grace.memberId])
    // Admins can't make admins, or take it away from each other.
    assert.isFalse(act('grace', 'admin', 'linus'))
    assert.isTrue(act('ada', 'admin', 'linus'))
    assert.isFalse(act('grace', 'unadmin', 'linus'))
    assert.isTrue(act('ada', 'unadmin', 'linus'))
    assert.deepEqual(group.admins, [all.grace.memberId])
  }).timeout(10_000)

  test('an owner who goes leaves the group to whoever was added first and is still in', ({
    assert,
  }) => {
    const { group, all, act, charter, members } = newGroup()
    const joined = (id: string) => Boolean(members.find((m) => m.memberId === id)?.identity)
    // Grace, Linus and Mallory were invited in that order.
    assert.equal(successorOf(charter, group, joined), all.grace.memberId)
    act('grace', 'leave')
    assert.equal(successorOf(charter, group, joined), all.linus.memberId)
    // Never someone who hasn't joined.
    const nobodyJoined = () => false
    assert.isNull(successorOf(charter, group, nobodyJoined))
    // After a handover the creator was there first.
    act('ada', 'owner', 'mallory')
    assert.equal(successorOf(charter, group, joined), all.ada.memberId)
    act('ada', 'leave')
    act('linus', 'leave')
    assert.isNull(successorOf(charter, group, joined))
  }).timeout(10_000)

  test('admins remove members, but not the owner or other admins', ({ assert }) => {
    const { group, all, act } = newGroup()
    act('ada', 'admin', 'grace')
    act('ada', 'admin', 'linus')
    assert.isFalse(act('grace', 'remove', 'ada'))
    assert.isFalse(act('grace', 'remove', 'linus'))
    assert.isFalse(act('mallory', 'remove', 'grace'))
    assert.isTrue(act('grace', 'remove', 'mallory'))
    assert.equal(group.gone[all.mallory.memberId], 'removed')
    // Once out, nothing of theirs counts.
    assert.isFalse(act('mallory', 'leave'))
    // Only the owner removes an admin, who then isn't one.
    assert.isTrue(act('ada', 'remove', 'linus'))
    assert.deepEqual(group.admins, [all.grace.memberId])
  }).timeout(10_000)

  test('anyone but the owner can leave', ({ assert }) => {
    const { group, all, act } = newGroup()
    assert.isFalse(act('ada', 'leave'))
    act('ada', 'admin', 'grace')
    assert.isTrue(act('grace', 'leave'))
    assert.equal(group.gone[all.grace.memberId], 'left')
    assert.deepEqual(group.admins, [])
  }).timeout(10_000)

  test('the owner hands over the group and stays on as an admin', ({ assert }) => {
    const { group, all, act } = newGroup()
    assert.isFalse(act('grace', 'owner', 'grace'))
    assert.isTrue(act('ada', 'owner', 'grace'))
    assert.equal(group.owner, all.grace.memberId)
    assert.deepEqual(group.admins, [all.ada.memberId])
    assert.isFalse(act('ada', 'remove', 'grace'))
    assert.isTrue(act('ada', 'leave'))
    assert.isTrue(act('grace', 'end'))
    assert.isTrue(group.ended)
    assert.isFalse(act('grace', 'admin', 'linus'))
  }).timeout(10_000)

  test('only the owner deletes the group', ({ assert }) => {
    const { group, act } = newGroup()
    act('ada', 'admin', 'grace')
    assert.isFalse(act('grace', 'end'))
    assert.isFalse(group.ended)
    assert.isTrue(act('ada', 'end'))
    assert.isTrue(group.ended)
  }).timeout(10_000)

  test('changes count once, in order, signed by whoever makes them', ({ assert }) => {
    const { chatId, charter, members, group, all, act } = newGroup()
    const { ada, grace, linus, mallory } = all
    const make = controlEntry(chatId, ada.memberId, ada.secrets, 1, 'admin', grace.memberId)
    const apply = (entry: ControlEntry) => applyControl(chatId, charter, members, group, entry)
    // Out of turn, forged or replayed: refused.
    assert.isFalse(act('ada', 'admin', 'grace', 2))
    assert.isFalse(apply({ ...make, memberId: linus.memberId }))
    assert.isFalse(
      apply(controlEntry(chatId, ada.memberId, mallory.secrets, 1, 'admin', mallory.memberId))
    )
    assert.isTrue(apply(make))
    assert.isFalse(apply(make))
    assert.isTrue(act('ada', 'unadmin', 'grace'))
    assert.isFalse(apply(make))
    assert.equal(group.n, 2)
    // Nor in another chat, or a chat of two.
    assert.isFalse(applyControl(newRef(), charter, members, initialGroup(charter), make))
    const pair = newChat(1)
    const pairMembers = membersOf(pair.charter)
    assert.isFalse(
      applyControl(chatId, pair.charter, pairMembers, initialGroup(pair.charter), make)
    )
    assert.isFalse(apply(null as never))
  }).timeout(10_000)

  test("ownership and admin rights go only to people who've joined", ({ assert }) => {
    const { chatId, charter, self } = newChat(2)
    const members = membersOf(charter)
    const group = initialGroup(charter)
    const [invitee] = charter.invited
    const entry = (n: number, act: ControlAct) =>
      controlEntry(chatId, charter.creator.memberId, self.secrets, n, act, invitee.memberId)
    assert.isFalse(applyControl(chatId, charter, members, group, entry(1, 'owner')))
    assert.isFalse(applyControl(chatId, charter, members, group, entry(1, 'admin')))
    // Removing them is fine.
    assert.isTrue(applyControl(chatId, charter, members, group, entry(1, 'remove')))
  }).timeout(10_000)

  test('group changes, avatars and moderated deletes are well-formed', ({ assert }) => {
    const chatId = newRef()
    const base = { v: 1, chatId, ref: newRef(), name: 'Ace', card: null }
    const check = (patch: object) =>
      checkPayload({ ...base, sentAt: new Date().toISOString(), ...patch }, chatId)
    const photo = { mime: 'image/jpeg', data: toB64(new Uint8Array(100)) }

    assert.equal(check({ type: 'group', set: 'name', body: 'Book club' }).body, 'Book club')
    assert.equal(check({ type: 'group', set: 'name', body: '' }).body, '')
    assert.throws(() => check({ type: 'group', set: 'name', body: 'two\nlines' }))
    assert.throws(() => check({ type: 'group', body: 'Book club' }))
    assert.deepEqual(check({ type: 'group', set: 'photo', body: '', photo }).photo, photo)
    assert.isNull(check({ type: 'group', set: 'photo', body: '', photo: null }).photo)
    assert.throws(() => check({ type: 'group', set: 'photo', body: 'x', photo }))
    assert.deepEqual(check({ type: 'avatar', body: '', photo }).photo, photo)
    const svg = { ...photo, mime: 'image/svg+xml' }
    assert.throws(() => check({ type: 'avatar', body: '', photo: svg }))
    assert.throws(() => check({ type: 'avatar', body: '', photo: { ...photo, data: 'a b' } }))
    const big = toB64(new Uint8Array(MAX_PHOTO_BYTES + 3))
    assert.throws(() => check({ type: 'avatar', body: '', photo: { ...photo, data: big } }))

    const ref = newRef()
    const of = newRef()
    assert.equal(check({ type: 'delete', body: ref, of }).of, of)
    assert.throws(() => check({ type: 'delete', body: ref, of: 'someone' }))

    const secret = toB64(newChatSecret())
    assert.deepEqual(check({ type: 'board', body: '', board: { n: 3, secret } }).board, {
      n: 3,
      secret,
    })
    assert.throws(() => check({ type: 'board', body: '', board: { n: 0, secret } }))
    assert.throws(() => check({ type: 'board', body: '', board: { n: 3, secret: 'short' } }))
    assert.throws(() => check({ type: 'board', body: 'x', board: { n: 3, secret } }))
  })
})

test.group('Group chats: moving boards', () => {
  /** Ada's group with Grace and Linus, both joined, and a way for anyone to make a change. */
  function newGroup() {
    const { chatId, charter, invitees, self } = newChat(2)
    const members = membersOf(charter)
    const all: Record<string, { memberId: string; secrets: typeof self.secrets }> = {
      ada: { memberId: charter.creator.memberId, secrets: self.secrets },
    }
    for (const [index, name] of ['grace', 'linus'].entries()) {
      const identity = generateIdentity()
      const { memberId, joinKey } = invitees[index]
      applyEntry(chatId, charter, members, joinEntry(chatId, memberId, identity.public, joinKey))
      all[name] = { memberId, secrets: identity.secrets }
    }
    const group = initialGroup(charter)
    const act = (who: string, what: ControlAct, target = '') =>
      applyControl(
        chatId,
        charter,
        members,
        group,
        controlEntry(chatId, all[who].memberId, all[who].secrets, group.n + 1, what, target)
      )
    const id = (who: string) => all[who].memberId
    const boardId = () => boardKeys(newChatSecret()).boardId
    return { chatId, charter, members, group, all, act, id, boardId }
  }

  test('removing someone asks the remover to move the board; leaving asks the owner', ({
    assert,
  }) => {
    const { group, act, id, boardId } = newGroup()
    // Nothing to move yet.
    assert.isFalse(act('ada', 'moved', boardId()))
    assert.isTrue(act('ada', 'admin', id('grace')))
    assert.isTrue(act('grace', 'remove', id('linus')))
    assert.equal(group.rotateBy, id('grace'))
    assert.equal(rotatorOf(group), id('grace'))
    // Only a board id names where it went.
    assert.isFalse(act('grace', 'moved', 'somewhere'))
    const first = boardId()
    assert.isTrue(act('grace', 'moved', first))
    assert.deepEqual(group.moves, [{ n: group.n, by: id('grace'), boardId: first }])
    assert.isNull(group.rotateBy)
    // Once moved, not again until someone else goes.
    assert.isFalse(act('ada', 'moved', boardId()))

    const { group: other, act: otherAct, id: otherId } = newGroup()
    assert.isTrue(otherAct('linus', 'leave'))
    assert.equal(other.rotateBy, otherId('ada'))
    assert.isFalse(otherAct('grace', 'moved', boardId()))
    assert.isTrue(otherAct('ada', 'moved', boardId()))
  }).timeout(10_000)

  test("the owner can move it when whoever should can't", ({ assert }) => {
    const { group, act, id, boardId } = newGroup()
    act('ada', 'admin', id('grace'))
    act('grace', 'remove', id('linus'))
    // Grace is still in, but the owner needn't wait for her.
    assert.isTrue(act('ada', 'moved', boardId()))
    assert.equal(group.moves?.[0].by, id('ada'))

    // And if whoever should has gone themselves, it falls to the owner.
    const second = newGroup()
    second.act('ada', 'admin', second.id('grace'))
    second.act('grace', 'remove', second.id('linus'))
    second.act('ada', 'remove', second.id('grace'))
    assert.equal(rotatorOf(second.group), second.id('ada'))
  }).timeout(10_000)

  test('each member makes the same next board every time, and nobody else can', ({ assert }) => {
    const { chatId, all } = newGroup()
    const once = nextBoardSecret(all.ada.secrets, chatId, 4)
    assert.deepEqual(nextBoardSecret(all.ada.secrets, chatId, 4), once)
    assert.notDeepEqual(nextBoardSecret(all.ada.secrets, chatId, 5), once)
    assert.notDeepEqual(nextBoardSecret(all.grace.secrets, chatId, 4), once)
    assert.notEqual(boardKeys(once).boardId, chatKeys(once).chatId)
  }).timeout(10_000)

  test('a mailbox entry counts only on its own board, and a later one gives a new token', ({
    assert,
  }) => {
    const { chatId, charter, members, all } = newGroup()
    const box = newBox()
    const grace = all.grace
    const entry = (epoch: number, send = box.send) =>
      boxEntry(chatId, grace.memberId, grace.secrets, { id: box.id, send }, false, epoch)
    assert.isTrue(applyEntry(chatId, charter, members, entry(0)))
    // Not carried to another board, nor listed twice on one.
    assert.isFalse(applyEntry(chatId, charter, members, entry(0), 1))
    assert.isFalse(applyEntry(chatId, charter, members, entry(0)))
    const send = newRef()
    assert.isTrue(applyEntry(chatId, charter, members, entry(1, send), 1))
    const listed = members.find((m) => m.memberId === grace.memberId)!.boxes
    assert.deepEqual(listed, [{ id: box.id, send, epoch: 1 }])
    // An entry claiming a different board than the one it's signed for fails.
    const forged = { ...entry(1, newRef()), epoch: 2 }
    assert.isFalse(applyEntry(chatId, charter, members, forged, 2))
  }).timeout(10_000)
})
