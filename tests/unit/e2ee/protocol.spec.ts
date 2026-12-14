import { test } from '@japa/runner'
import { fromB64, toB64, utf8, fromUtf8 } from '#shared/e2ee/bytes'
import {
  type DeviceBundle,
  verifyIdentity,
  EPOCHS,
  dropOldEpochs,
  epochAt,
  epochKeys,
  epochSchedule,
  generateDecoy,
  generateDecoys,
  verifyEpochUpload,
  generateDevice,
  generateIdentity,
  PREKEY_GRACE_MS,
  PREKEY_ROTATION_MS,
  prekeysDue,
  rotatePrekeys,
  verifyBundle,
} from '#shared/e2ee/keys'
import { initiate, respond } from '#shared/e2ee/pqxdh'
import {
  ChainStartMissingError,
  MAX_SKIP,
  type RatchetMessage,
  decodeHeader,
  encodeHeader,
  initInitiator,
  initResponder,
  ratchetDecrypt,
  ratchetEncrypt,
} from '#shared/e2ee/ratchet'
import { type LocalDevice, openFrom, sealFor } from '#shared/e2ee/session'
import { pad, unpad } from '#shared/e2ee/padding'
import { fromStorable, toStorable } from '#shared/e2ee/storable'

function device(
  identity = generateIdentity(),
  oneTime = 2
): LocalDevice & { bundle: DeviceBundle } {
  const { registration, secrets } = generateDevice(identity, oneTime)
  const upload = registration.oneTime!
  return {
    identity,
    deviceId: registration.deviceId,
    secrets,
    bundle: {
      deviceId: registration.deviceId,
      identity: identity.public,
      cert: registration.cert,
      spk: registration.spk,
      pqLastResort: registration.pqLastResort,
      opk: upload.opks[0],
      pqOpk: upload.pqOpks[0],
      batches: [upload.batch],
    },
  }
}

/** Alice ↔ Bob ratchet pair after PQXDH. */
function pair() {
  const alice = device()
  const bob = device()
  const a = initiate(alice, verifyBundle(bob.bundle))
  const b = respond(bob, a.init)
  const aState = initInitiator(a.sk, a.sid, a.ad, fromB64(bob.bundle.spk.pub))
  const bState = initResponder(b.sk, b.sid, b.ad, {
    publicKey: bob.secrets.spk.pub,
    secretKey: bob.secrets.spk.secret,
  })
  return { alice, bob, a, b, aState, bState }
}

const text = (s: string) => utf8(s)

/** Decrypts and returns the plaintext as a string. */
async function readText(promise: Promise<{ plaintext: Uint8Array }>) {
  const { plaintext } = await promise
  return fromUtf8(plaintext)
}

test.group('E2EE / keys', () => {
  test('a device bundle verifies, and any tampering is rejected', ({ assert }) => {
    const { bundle } = device()
    assert.doesNotThrow(() => verifyBundle(bundle))

    const otherIdentity = generateIdentity()
    assert.throws(() => verifyBundle({ ...bundle, identity: otherIdentity.public }))
    assert.throws(() => verifyBundle({ ...bundle, deviceId: 'someone-elses-device' }))
    assert.throws(() => verifyBundle({ ...bundle, spk: { ...bundle.spk, id: bundle.spk.id + 1 } }))
    assert.throws(() => verifyBundle({ ...bundle, opk: { ...bundle.opk!, pub: bundle.spk.pub } }))
    // Swapping in another device's (validly signed) last-resort key breaks the cert.
    const other = device().bundle
    assert.throws(
      () => verifyBundle({ ...bundle, pqLastResort: other.pqLastResort }),
      /certificate/
    )
    // One-time prekeys need their signed batch, at the right position.
    assert.throws(() => verifyBundle({ ...bundle, batches: [] }), /batch/)
    assert.throws(() => verifyBundle({ ...bundle, batches: other.batches }), /batch/)
    assert.throws(() => verifyBundle({ ...bundle, opk: { ...bundle.opk!, index: 1 } }), /batch/)
    // A pinned identity must match.
    assert.throws(() => verifyBundle(bundle, otherIdentity.public))
  })

  test('identities bind all three keys; neither signature half can be dropped', ({ assert }) => {
    const { public: identity } = generateIdentity()
    const other = generateIdentity().public
    assert.doesNotThrow(() => verifyIdentity(identity))
    // Swapping just the ML-DSA key (or just the Ed25519 key) is caught.
    assert.throws(() => verifyIdentity({ ...identity, pq: other.pq }))
    assert.throws(() => verifyIdentity({ ...identity, sig: other.sig }))
    // Both halves of the hybrid signature must verify.
    assert.throws(() =>
      verifyIdentity({ ...identity, binding: { ...identity.binding, ed: other.binding.ed } })
    )
    assert.throws(() =>
      verifyIdentity({ ...identity, binding: { ...identity.binding, pq: other.binding.pq } })
    )
    assert.throws(() =>
      verifyIdentity({ ...identity, binding: { ed: identity.binding.ed, pq: '' } })
    )
  })

  test('decoys look like real browsers, in every epoch', ({ assert }) => {
    const identity = generateIdentity()
    const { registration } = generateDevice(identity, EPOCHS)
    const { deviceId, cert, spk, pqLastResort, oneTime } = registration
    const decoy = generateDecoy()
    const first = epochAt()
    verifyEpochUpload(verifyIdentity(decoy.bundle.identity), decoy.bundle.deviceId, decoy.upload)
    const shape = (b: object) => JSON.stringify(b).replace(/"id":\d+/g, '"id":0').length
    for (const epoch of [first, first + 7, first + EPOCHS - 1]) {
      const mine = epochKeys(oneTime!, first, epoch)!
      // Someone who registered earlier is on the same slot.
      assert.equal(
        epochKeys(oneTime!, first - 5, epoch)?.opk.index ?? mine.opk.index,
        mine.opk.index
      )
      const real = { deviceId, identity: identity.public, cert, spk, pqLastResort, ...mine }
      const fake = { ...decoy.bundle, ...epochKeys(decoy.upload, first, epoch)! }
      verifyBundle(real)
      verifyBundle(fake)
      assert.equal(shape(fake), shape(real))
    }
    assert.isNull(epochKeys(oneTime!, first, first + EPOCHS))
  }).timeout(10_000)

  test('a decoy can have several browsers under one identity', ({ assert }) => {
    const decoys = generateDecoys(3)
    assert.lengthOf(decoys, 3)
    assert.lengthOf(new Set(decoys.map((d) => d.bundle.deviceId)), 3)
    assert.lengthOf(new Set(decoys.map((d) => JSON.stringify(d.bundle.identity))), 1)
    const epoch = epochAt()
    for (const { bundle, upload } of decoys) {
      verifyEpochUpload(verifyIdentity(bundle.identity), bundle.deviceId, upload)
      verifyBundle({ ...bundle, ...epochKeys(upload, epoch)! })
    }
  }).timeout(20_000)

  test("an invitation can't be opened once its keys are dropped", async ({ assert }) => {
    const identity = generateIdentity()
    const { registration, secrets } = generateDevice(identity, EPOCHS)
    const { deviceId, cert, spk, pqLastResort, oneTime } = registration
    const now = Date.now()
    const keys = epochKeys(oneTime!, epochAt(now))!
    const bundle = { deviceId, identity: identity.public, cert, spk, pqLastResort, ...keys }
    const { init } = initiate(device(), verifyBundle(bundle))
    const self = { identity, deviceId, secrets }

    let schedule = epochSchedule(oneTime!, epochAt(now))
    schedule = dropOldEpochs(secrets, schedule, now + 31 * 86_400_000)
    respond(self, init) // still waiting to be read
    schedule = dropOldEpochs(secrets, schedule, now + 62 * 86_400_000)
    assert.isBelow(schedule.length, EPOCHS)
    assert.throws(() => respond(self, init))
  }).timeout(10_000)
})

test.group('E2EE / PQXDH', () => {
  test('both sides derive the same secret, with and without one-time prekeys', ({ assert }) => {
    for (const withOneTime of [true, false]) {
      const alice = device()
      const bob = device()
      const bundle = withOneTime ? bob.bundle : { ...bob.bundle, opk: undefined, pqOpk: undefined }
      const a = initiate(alice, verifyBundle(bundle))
      const b = respond(bob, a.init)
      assert.deepEqual(a.sk, b.sk)
      assert.deepEqual(a.sid, b.sid)
      assert.deepEqual(a.ad, b.ad)
      assert.equal(a.init.pqOneTime, withOneTime)
    }
  })

  test('the handshake is signed: any change, or another signer, is rejected', ({ assert }) => {
    const alice = device()
    const bob = device()
    const { init } = initiate(alice, verifyBundle(bob.bundle))
    const second = initiate(alice, verifyBundle(bob.bundle)).init
    const mallory = device()
    const forged = initiate(mallory, verifyBundle(bob.bundle)).init

    const rejected = /Handshake signature/
    assert.throws(() => respond(bob, { ...init, pqCt: second.pqCt }), rejected)
    assert.throws(() => respond(bob, { ...init, ek: second.ek }), rejected)
    assert.throws(() => respond(bob, { ...init, deviceId: mallory.deviceId }), rejected)
    assert.throws(() => respond(bob, { ...init, opkId: undefined }), rejected)
    // Mallory's valid signature doesn't pass for Alice's identity, or vice versa.
    assert.throws(() => respond(bob, { ...forged, identity: alice.identity.public }), rejected)
    assert.throws(() => respond(bob, { ...init, sig: forged.sig }), rejected)
    // Both halves are required.
    assert.throws(
      () => respond(bob, { ...init, sig: { ...init.sig, pq: forged.sig.pq } }),
      rejected
    )
    assert.throws(
      () => respond(bob, { ...init, sig: { ...init.sig, ed: forged.sig.ed } }),
      rejected
    )
    // Sent to Bob, it can't be replayed to another device.
    assert.throws(() => respond(device(bob.identity), init))
  })

  test('the responder rejects unknown prekeys', ({ assert }) => {
    const alice = device()
    const bob = device()
    const { init } = initiate(alice, verifyBundle(bob.bundle))
    assert.doesNotThrow(() => respond(bob, init))
    delete bob.secrets.opks[init.opkId!]
    assert.throws(() => respond(bob, init), /one-time prekey/)
  })
})

test.group('E2EE / hybrid ratchet', () => {
  test('round-trips in both directions over many turns', async ({ assert }) => {
    let { aState, bState } = pair()
    for (let turn = 0; turn < 5; turn++) {
      const toBob = await ratchetEncrypt(aState, text(`a${turn}`))
      aState = toBob.state
      const atBob = await ratchetDecrypt(bState, toBob.message)
      bState = atBob.state
      assert.equal(fromUtf8(atBob.plaintext), `a${turn}`)

      const toAlice = await ratchetEncrypt(bState, text(`b${turn}`))
      bState = toAlice.state
      const atAlice = await ratchetDecrypt(aState, toAlice.message)
      aState = atAlice.state
      assert.equal(fromUtf8(atAlice.plaintext), `b${turn}`)
    }
  })

  test('every reply carries a fresh ML-KEM ciphertext mixed into the root key', async ({
    assert,
  }) => {
    let { aState, bState } = pair()
    const first = await ratchetEncrypt(aState, text('hi'))
    aState = first.state
    assert.isNull(decodeHeader(fromB64(first.message.header)).kemCt)
    ;({ state: bState } = await ratchetDecrypt(bState, first.message))

    const reply = await ratchetEncrypt(bState, text('hey'))
    const header = decodeHeader(fromB64(reply.message.header))
    assert.isNotNull(header.kemCt)

    // Swap in a different (valid-length) KEM ciphertext: decapsulation gives
    // another secret, the root key diverges, and the message is rejected.
    const forged = { ...header, kemCt: fromB64(first.message.header).slice(0, 1568) }
    const forgedMessage = { header: toB64(encodeHeader(forged)), body: reply.message.body }
    await assert.rejects(() => ratchetDecrypt(aState, forgedMessage))

    const ok = await ratchetDecrypt(aState, reply.message)
    assert.equal(fromUtf8(ok.plaintext), 'hey')
    assert.notDeepEqual(ok.state.rk, aState.rk)
  })

  test('handles out-of-order delivery, holding messages until their chain starts', async ({
    assert,
  }) => {
    let { aState, bState } = pair()
    const sent: RatchetMessage[] = []
    for (let i = 0; i < 4; i++) {
      const out = await ratchetEncrypt(aState, text(`m${i}`))
      aState = out.state
      sent.push(out.message)
    }

    // m2 arrives before m0, the only message carrying the chain's ML-KEM data.
    await assert.rejects(() => ratchetDecrypt(bState, sent[2]), ChainStartMissingError)

    // Once m0 has started the chain, the rest open in any order (m2 included).
    for (const i of [0, 3, 2, 1]) {
      const out = await ratchetDecrypt(bState, sent[i])
      bState = out.state
      assert.equal(fromUtf8(out.plaintext), `m${i}`)
    }
  })

  test('only the first message of a chain carries ML-KEM data', async ({ assert }) => {
    let { aState, bState } = pair()
    // Bob replies once so Alice's next chain also encapsulates to his key.
    const first = await ratchetEncrypt(aState, text('hi'))
    aState = first.state
    ;({ state: bState } = await ratchetDecrypt(bState, first.message))
    const reply = await ratchetEncrypt(bState, text('hey'))
    ;({ state: aState } = await ratchetDecrypt(aState, reply.message))

    const sizes = []
    for (let i = 0; i < 5; i++) {
      const out = await ratchetEncrypt(aState, text(`burst ${i}`))
      aState = out.state
      const header = decodeHeader(fromB64(out.message.header))
      sizes.push(fromB64(out.message.header).length)
      if (i === 0) {
        assert.isNotNull(header.kemEk)
        assert.isNotNull(header.kemCt)
      } else {
        assert.isNull(header.kemEk)
        assert.isNull(header.kemCt)
      }
      // Every message still decrypts.
      const opened = await ratchetDecrypt(bState, out.message)
      bState = opened.state
      assert.equal(fromUtf8(opened.plaintext), `burst ${i}`)
    }
    assert.isAbove(sizes[0], 3000)
    for (const size of sizes.slice(1)) assert.isBelow(size, 200)
  })

  test("stripping a chain's ML-KEM data doesn't get past the receiver", async ({ assert }) => {
    const { aState, bState } = pair()
    const out = await ratchetEncrypt(aState, text('first'))
    const header = decodeHeader(fromB64(out.message.header))
    const stripped = {
      header: toB64(encodeHeader({ ...header, kemEk: null, kemCt: null })),
      body: out.message.body,
    }
    // Treated as "chain not started" (nothing changes), never decrypted.
    await assert.rejects(() => ratchetDecrypt(bState, stripped), ChainStartMissingError)
    // And the genuine message still opens afterward.
    const opened = await ratchetDecrypt(bState, out.message)
    assert.equal(fromUtf8(opened.plaintext), 'first')

    // Claiming chain data on a later message (n > 0) of the same chain is
    // also rejected: the header is authenticated.
    const second = await ratchetEncrypt(out.state, text('second'))
    const h2 = decodeHeader(fromB64(second.message.header))
    const padded = {
      header: toB64(encodeHeader({ ...h2, kemEk: header.kemEk })),
      body: second.message.body,
    }
    await assert.rejects(() => ratchetDecrypt(opened.state, padded))
  })

  test('rejects replays, bit flips and too many skipped messages', async ({ assert }) => {
    let { aState, bState } = pair()
    const out = await ratchetEncrypt(aState, text('once'))
    aState = out.state
    ;({ state: bState } = await ratchetDecrypt(bState, out.message))
    await assert.rejects(() => ratchetDecrypt(bState, out.message))

    const next = await ratchetEncrypt(aState, text('flip'))
    const body = fromB64(next.message.body)
    body[body.length - 1] ^= 1
    await assert.rejects(() => ratchetDecrypt(bState, { ...next.message, body: toB64(body) }))
    const header = fromB64(next.message.header)
    header[header.length - 1] ^= 1
    await assert.rejects(() => ratchetDecrypt(bState, { ...next.message, header: toB64(header) }))
    // The session is untouched by those failures.
    assert.equal(await readText(ratchetDecrypt(bState, next.message)), 'flip')

    const far = decodeHeader(fromB64(next.message.header))
    const tooFar = { ...far, n: far.n + MAX_SKIP + 2 }
    await assert.rejects(
      () =>
        ratchetDecrypt(bState, { header: toB64(encodeHeader(tooFar)), body: next.message.body }),
      /skipped/
    )
  })

  test('state survives storage round-trips', async ({ assert }) => {
    let { aState, bState } = pair()
    const out = await ratchetEncrypt(aState, text('stored'))
    aState = fromStorable(toStorable(out.state))
    bState = fromStorable(toStorable(bState))
    const got = await ratchetDecrypt(bState, out.message)
    assert.equal(fromUtf8(got.plaintext), 'stored')
    const again = await ratchetEncrypt(aState, text('again'))
    assert.equal(await readText(ratchetDecrypt(got.state, again.message)), 'again')
  })
})

test.group('E2EE / sessions', () => {
  test('first contact via bundle, then both sides talk without bundles', async ({ assert }) => {
    const alice = device()
    const bob = device()

    const s1 = await sealFor(alice, null, bob.bundle, text('hello'))
    assert.exists(s1.envelope.init)
    const r1 = await openFrom(bob, null, s1.envelope, { expectedIdentity: alice.identity.public })
    assert.equal(fromUtf8(r1.plaintext), 'hello')
    assert.deepEqual(r1.consumed, { opkId: bob.bundle.opk!.id, pqOpkId: bob.bundle.pqOpk!.id })

    const s2 = await sealFor(bob, r1.record, null, text('hi alice'))
    assert.notExists(s2.envelope.init)
    const r2 = await openFrom(alice, s1.record, s2.envelope)
    assert.equal(fromUtf8(r2.plaintext), 'hi alice')

    // Once Bob answered, Alice stops attaching the PQXDH init.
    const s3 = await sealFor(alice, r2.record, null, text('great'))
    assert.notExists(s3.envelope.init)
  })

  test("an old first message sent again can't start its session again", async ({ assert }) => {
    const alice = device()
    const bob = device()
    const first = await sealFor(alice, null, bob.bundle, text('hello'))
    const opened = await openFrom(bob, null, first.envelope)
    // Even once the session itself is gone from the record (only a few are kept).
    const forgotten = { ...opened.record, sessions: [] }
    await assert.rejects(() => openFrom(bob, forgotten, first.envelope), /already opened/)
  })

  test('signed prekeys are replaced, and old ones open late first messages for a while', async ({
    assert,
  }) => {
    const bob = device()
    const now = Date.now()
    // No one-time keys: these sessions rest on the signed prekeys alone.
    const oldBundle = { ...bob.bundle, opk: undefined, pqOpk: undefined, batches: undefined }
    assert.isFalse(prekeysDue(bob.secrets, now))
    assert.isTrue(prekeysDue(bob.secrets, now + PREKEY_ROTATION_MS))

    const early = await sealFor(device(), null, oldBundle, text('sent before'))
    const later = await sealFor(device(), null, oldBundle, text('sent long before'))
    const rotated = rotatePrekeys(bob.identity, bob.deviceId, bob.secrets, now)
    const newBundle = { ...oldBundle, cert: rotated.cert, spk: rotated.spk }
    newBundle.pqLastResort = rotated.pqLastResort
    verifyBundle(newBundle, bob.identity.public)
    assert.notEqual(rotated.spk.id, bob.bundle.spk.id)
    const bobNow = { ...bob, secrets: rotated.secrets }

    assert.equal(await readText(openFrom(bobNow, null, early.envelope)), 'sent before')
    const fresh = await sealFor(device(), null, newBundle, text('after'))
    assert.equal(await readText(openFrom(bobNow, null, fresh.envelope)), 'after')

    // Past the grace period the old private keys are gone.
    const again = rotatePrekeys(
      bob.identity,
      bob.deviceId,
      rotated.secrets,
      now + PREKEY_GRACE_MS + 1
    )
    assert.lengthOf(again.secrets.previous!, 1)
    await assert.rejects(
      () => openFrom({ ...bob, secrets: again.secrets }, null, later.envelope),
      /signed prekey/
    )
  })

  test('rejects a sender whose identity differs from the expected one', async ({ assert }) => {
    const alice = device()
    const bob = device()
    const sealed = await sealFor(alice, null, bob.bundle, text('x'))
    await assert.rejects(
      () => openFrom(bob, null, sealed.envelope, { expectedIdentity: generateIdentity().public }),
      /identity/
    )
  })

  test('simultaneous first contact converges on one session', async ({ assert }) => {
    const alice = device()
    const bob = device()
    const fromAlice = await sealFor(alice, null, bob.bundle, text('a'))
    const fromBob = await sealFor(bob, null, alice.bundle, text('b'))

    const atBob = await openFrom(bob, fromBob.record, fromAlice.envelope)
    const atAlice = await openFrom(alice, fromAlice.record, fromBob.envelope)
    assert.lengthOf(atBob.record.sessions, 2)

    const nextA = await sealFor(alice, atAlice.record, null, text('a2'))
    const nextB = await sealFor(bob, atBob.record, null, text('b2'))
    assert.equal(
      decodeHeader(fromB64(nextA.envelope.header)).sid.join(),
      decodeHeader(fromB64(nextB.envelope.header)).sid.join()
    )
    assert.equal(await readText(openFrom(bob, atBob.record, nextA.envelope)), 'a2')
    assert.equal(await readText(openFrom(alice, atAlice.record, nextB.envelope)), 'b2')
  })
})

test.group('E2EE / padding', () => {
  test('pads to 160-byte buckets and strips it again', ({ assert }) => {
    for (const length of [0, 1, 159, 160, 500]) {
      const data = new Uint8Array(length).fill(7)
      const padded = pad(data)
      assert.equal(padded.length % 160, 0)
      assert.isAbove(padded.length, length)
      assert.deepEqual(unpad(padded), data)
    }
    assert.throws(() => unpad(new Uint8Array(160)))
  })
})
