import vine from '@vinejs/vine'
import { b64 } from '#validators/e2ee'
import { apnsToken } from '#validators/push'
import { MAX_VIDEO_PARTS } from '#shared/chat/protocol'

/** 16 random bytes. */
const id = () => b64(22).minLength(22)
/** 32 random bytes. */
const token = () => b64(43).minLength(43)
/** One encrypted message or entry. */
const body = (kib = 96) =>
  vine
    .string()
    .minLength(1)
    .maxLength(kib * 1024)

/** One sealed image, base64url: just under 8 MiB of characters. */
const blobBody = () =>
  vine
    .string()
    .minLength(1)
    .maxLength(8_600_000)
    .regex(/^[A-Za-z0-9_-]+$/)

const pass = () => vine.object({ keyId: id(), message: b64(128), signature: b64(400) })
const readBox = () => vine.object({ id: id(), read: token() })
const counter = () => vine.number().withoutDecimals().min(0)
const target = {
  address: vine.string().maxLength(254).optional(),
  card: vine.string().maxLength(512).optional(),
}

/** One-time keys, and the signature that covers them all. */
const oneTime = () =>
  vine.object({ batch: body(), keys: vine.array(body()).minLength(1).maxLength(20) })

/** The most mailboxes one browser asks about at once. */
export const MAX_BOXES = 1000
const readBoxes = () => vine.array(readBox()).minLength(1).maxLength(MAX_BOXES)

export const anonymousValidators = {
  'mailbox/create': vine.create({
    pass: pass(),
    id: id(),
    read: token(),
    send: token(),
    bundle: body(),
    oneTime: oneTime(),
  }),
  // More one-time keys, a re-signed bundle (new signed prekeys), or both.
  'mailbox/keys': vine.create({
    id: id(),
    read: token(),
    oneTime: oneTime().optional(),
    bundle: body().optional(),
  }),
  'mailbox/bundle': vine.create({ id: id(), send: token() }),
  'mailbox/send': vine.create({
    messages: vine
      .array(
        vine.object({
          id: id(),
          send: token(),
          ref: id(),
          body: body(),
          ring: token().optional(),
          // Older apps also send a sealed `peek` preview. It isn't listed
          // here, so it's dropped: notifications never carry message content.
        })
      )
      .minLength(1)
      .maxLength(210),
  }),
  'mailbox/read': vine.create({ boxes: readBoxes() }),
  'mailbox/ack': vine.create({
    boxes: readBoxes(),
    ids: vine.array(counter()).maxLength(500),
  }),
  'mailbox/remove': vine.create({ boxes: readBoxes() }),
  'mailbox/rekey': vine.create({ id: id(), read: token(), send: token(), keepOld: vine.boolean() }),
  'mailbox/notify': vine.create({
    boxes: vine
      .array(vine.object({ id: id(), read: token(), ringKey: token() }))
      .minLength(1)
      .maxLength(MAX_BOXES),
    token: apnsToken().nullable(),
  }),
  'mailbox/watch': vine.create({ boxes: readBoxes() }),
  'board/create': vine.create({ pass: pass(), id: id(), token: token() }),
  'board/post': vine.create({
    id: id(),
    token: token(),
    ref: id(),
    body: body(),
    pass: pass().optional(),
  }),
  'board/read': vine.create({ id: id(), token: token(), after: counter() }),
  'vault/create': vine.create({ pass: pass(), id: id(), token: token() }),
  'vault/read': vine.create({ id: id(), token: token(), after: counter() }),
  'vault/remove': vine.create({ id: id(), token: token() }),
  'vault/write': vine.create({
    id: id(),
    token: token(),
    items: vine
      .array(vine.object({ key: token(), base: counter(), body: body() }))
      .minLength(1)
      .maxLength(100),
  }),
  'vault/blob/put': vine.create({ id: id(), token: token(), key: token(), body: blobBody() }),
  'vault/blob/get': vine.create({ id: id(), token: token(), key: token() }),
  'vault/blob/remove': vine.create({
    id: id(),
    token: token(),
    keys: vine.array(token()).minLength(1).maxLength(100),
  }),
  // Several blobs in one request, so one new email isn't one request of its own size.
  'vault/blobs/put': vine.create({
    id: id(),
    token: token(),
    blobs: vine
      .array(vine.object({ key: token(), body: blobBody() }))
      .minLength(1)
      .maxLength(50),
  }),
  'vault/blobs/get': vine.create({
    id: id(),
    token: token(),
    keys: vine.array(token()).minLength(1).maxLength(50),
  }),
  'vault/forget': vine.create({
    id: id(),
    token: token(),
    items: vine
      .array(vine.object({ key: token(), base: counter() }))
      .minLength(1)
      .maxLength(100),
  }),
  'wake/clear': vine.create({ ids: vine.array(token()).minLength(1).maxLength(100) }),
  'blob/put': vine.create({
    pass: pass(),
    id: id(),
    token: token(),
    body: blobBody(),
    days: vine.number().withoutDecimals().min(1).max(30),
    /** A video's parts, counting this first one. */
    parts: vine.number().withoutDecimals().min(1).max(MAX_VIDEO_PARTS).optional(),
  }),
  'blob/part': vine.create({
    id: id(),
    token: token(),
    idx: vine
      .number()
      .withoutDecimals()
      .min(1)
      .max(MAX_VIDEO_PARTS - 1),
    body: blobBody(),
  }),
  'blob/get': vine.create({
    id: id(),
    token: token(),
    idx: vine
      .number()
      .withoutDecimals()
      .min(0)
      .max(MAX_VIDEO_PARTS - 1)
      .optional(),
  }),
  /** The key passes are signed with: the same for everyone, so a browser checks it here. */
  'door/pass-key': vine.create({}),
  'door/lookup': vine.create({ pass: pass(), ...target }),
  'door/invite': vine.create({
    pass: pass(),
    ...target,
    ref: id(),
    envelopes: vine
      // An invitation carries the sender's address claim and account vouch:
      // each holds post-quantum keys and signatures.
      .array(vine.object({ deviceId: b64(32), body: body(160) }))
      .minLength(1)
      .maxLength(10),
  }),
}

/** An Ed25519 (43 chars) and ML-DSA-87 (3456 chars) public key, base64url. */
export const proofValidator = vine.create({
  key: vine.object({ ed: b64(43).minLength(43), pq: b64(3456).minLength(3456) }),
})

export const passesValidator = vine.create({
  keyId: id(),
  blinded: vine.array(b64(400)).minLength(1).maxLength(100),
})
