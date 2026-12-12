import { test } from '@japa/runner'
import { toB64 } from '#shared/e2ee/bytes'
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
} from '#shared/chat/protocol'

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

  test('names are one visible line of at most 50 characters', ({ assert }) => {
    assert.equal(cleanName('  Ada\n\t Lovelace '), 'Ada Lovelace')
    assert.equal(cleanName('Gra​ce‮ecarg\u0007'), 'Graceecarg')
    assert.equal(cleanName('José 李 🎉'), 'José 李 🎉')
    assert.lengthOf([...cleanName('🎉'.repeat(80))], 50)
    assert.equal(cleanName('​ ‮'), '')
    assert.equal(cleanName({ name: 'x' }), '')
  })
})
