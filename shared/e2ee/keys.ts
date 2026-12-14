/**
 * Long-term keys and the signed, public "bundles" the server hands out.
 * Protocol v2: every signature is hybrid (Ed25519 + ML-DSA-87).
 *
 * Identity (one per user, shared by all their devices via the key backup):
 *   IK_sig  Ed25519    } together sign everything below (HybridSig)
 *   IK_pq   ML-DSA-87  }
 *   IK_dh   X25519     used in PQXDH
 *   binding            hybrid self-signature tying the three together
 *
 * Device (one per browser, never backed up):
 *   cert          hybrid signature over the device id, its signed X25519
 *                 prekey and its last-resort ML-KEM-1024 prekey, so the
 *                 server can't add devices or swap keys
 *   opk / pqOpk   one-time X25519 / ML-KEM-1024 prekeys, uploaded in
 *                 Merkle batches; one hybrid signature covers a batch
 *
 * Wire format is JSON with base64url strings. Every signed message starts
 * with a context label, so a signature for one purpose can't be replayed as
 * another.
 */
import { type Bytes, concat, fromB64Len, lp, randomBytes, toB64, u32, utf8 } from './bytes.js'
import { type HybridSig, type HybridSigner, signHybrid, verifyHybrid } from './hybrid_sig.js'
import { buildTree, verifyPath } from './merkle.js'
import {
  ED25519_PUB_LEN,
  Ed25519,
  MLDSA87,
  MLDSA_PUB_LEN,
  MLKEM1024,
  MLKEM_EK_LEN,
  ProtocolError,
  X25519,
  X25519_LEN,
} from './primitives.js'

export const PROTOCOL = 'Chatter-v2'

export type { HybridSig }

export type PublicIdentity = {
  /** Ed25519 public key. */
  sig: string
  /** X25519 public key. */
  dh: string
  /** ML-DSA-87 public key. */
  pq: string
  /** Hybrid self-signature over (sig, dh, pq). */
  binding: HybridSig
}

/** A prekey covered by the device certificate. */
export type Prekey = { id: number; pub: string }

/** A one-time prekey: proven to be in a signed batch by its Merkle path. */
export type OneTimePrekey = {
  id: number
  pub: string
  batch: string
  index: number
  path: string[]
}

export type PrekeyBatch = { id: string; root: string; count: number; sig: HybridSig }

export type DeviceBundle = {
  deviceId: string
  identity: PublicIdentity
  cert: HybridSig
  spk: Prekey
  pqLastResort: Prekey
  opk?: OneTimePrekey
  pqOpk?: OneTimePrekey
  /** The signed batches of any one-time prekeys included. */
  batches?: PrekeyBatch[]
}

export type IdentitySecrets = { sigSecret: Bytes; dhSecret: Bytes; pqSeed: Bytes }

export type IdentityKeys = { public: PublicIdentity; secrets: IdentitySecrets }

export type OneTimeKind = 'opk' | 'pq-opk'

/** Private halves of a device's prekeys, kept only in the browser. */
type PrekeySecret = { id: number; secret: Bytes; pub: Bytes }

export type DeviceSecrets = {
  spk: PrekeySecret
  pqLastResort: PrekeySecret
  opks: Record<number, Bytes>
  pqOpks: Record<number, Bytes>
  /** When `spk` and `pqLastResort` were made. Missing on older devices. */
  madeAt?: number
  /**
   * Signed prekeys replaced by a rotation, kept a while so first messages
   * already on their way still open. Missing on older devices.
   */
  previous?: { spk: PrekeySecret; pqLastResort: PrekeySecret; retiredAt: number }[]
}

/** How often a device's signed prekeys are replaced. */
export const PREKEY_ROTATION_MS = 30 * 24 * 60 * 60_000
/** How long replaced prekeys still open first messages sent before the change. */
export const PREKEY_GRACE_MS = 60 * 24 * 60 * 60_000

export type OneTimeUpload = { batch: PrekeyBatch; opks: OneTimePrekey[]; pqOpks: OneTimePrekey[] }

export type DeviceRegistration = {
  deviceId: string
  cert: HybridSig
  spk: Prekey
  pqLastResort: Prekey
  oneTime: OneTimeUpload | null
}

const DEVICE_ID_BYTES = 16

export function newDeviceId() {
  return toB64(randomBytes(DEVICE_ID_BYTES))
}

/** Random 31-bit ids, so prekey ids reveal nothing about how many exist. */
function newPrekeyId() {
  return new DataView(randomBytes(4).buffer).getUint32(0) & 0x7fffffff
}

const label = (purpose: string) => utf8(`${PROTOCOL}/${purpose}`)

const signer = (secrets: IdentitySecrets): HybridSigner => ({
  edSecret: secrets.sigSecret,
  pqSeed: secrets.pqSeed,
})

/* -------------------------------- Identity -------------------------------- */

function bindingMessage(sig: Uint8Array, dh: Uint8Array, pq: Uint8Array) {
  return lp(label('identity'), sig, dh, pq)
}

/** X25519 base point (u = 9), so dh(secret, base) yields the public key. */
function basePoint() {
  const out = new Uint8Array(32)
  out[0] = 9
  return out
}

export function identityFromSecrets(secrets: IdentitySecrets): IdentityKeys {
  const sig = Ed25519.publicKeyOf(secrets.sigSecret)
  const dh = X25519.dh(secrets.dhSecret, basePoint())
  const pqPair = MLDSA87.generate(secrets.pqSeed)
  pqPair.secretKey.fill(0)
  return {
    public: {
      sig: toB64(sig),
      dh: toB64(dh),
      pq: toB64(pqPair.publicKey),
      binding: signHybrid(signer(secrets), bindingMessage(sig, dh, pqPair.publicKey)),
    },
    secrets,
  }
}

export function generateIdentity(): IdentityKeys {
  return identityFromSecrets({
    sigSecret: Ed25519.generate().secretKey,
    dhSecret: X25519.generate().secretKey,
    pqSeed: randomBytes(32),
  })
}

export type DecodedIdentity = { sig: Bytes; dh: Bytes; pq: Bytes }

export function decodeIdentity(identity: PublicIdentity): DecodedIdentity {
  return {
    sig: fromB64Len(identity.sig, ED25519_PUB_LEN, 'identity key'),
    dh: fromB64Len(identity.dh, X25519_LEN, 'identity key'),
    pq: fromB64Len(identity.pq, MLDSA_PUB_LEN, 'identity key'),
  }
}

const verifierOf = (identity: DecodedIdentity) => ({ ed: identity.sig, pq: identity.pq })

/** Throws unless the identity's three keys are bound by its hybrid signature. */
export function verifyIdentity(identity: PublicIdentity): DecodedIdentity {
  const decoded = decodeIdentity(identity)
  const message = bindingMessage(decoded.sig, decoded.dh, decoded.pq)
  if (!verifyHybrid(verifierOf(decoded), message, identity.binding)) {
    throw new ProtocolError('Identity binding signature is invalid')
  }
  return decoded
}

export function sameIdentity(a: PublicIdentity, b: PublicIdentity) {
  return a.sig === b.sig && a.dh === b.dh && a.pq === b.pq
}

/** Signs `message` (already labeled) with an identity. */
export function signWithIdentity(secrets: IdentitySecrets, message: Uint8Array) {
  return signHybrid(signer(secrets), message)
}

export function verifyWithIdentity(
  identity: DecodedIdentity,
  message: Uint8Array,
  sig: HybridSig | undefined
) {
  return verifyHybrid(verifierOf(identity), message, sig)
}

/* ------------------------------ Device cert ------------------------------ */

function certMessage(deviceId: string, spk: Prekey, pqLastResort: Prekey) {
  return lp(
    label('device'),
    utf8(deviceId),
    u32(spk.id),
    fromB64Len(spk.pub, X25519_LEN, 'prekey'),
    u32(pqLastResort.id),
    fromB64Len(pqLastResort.pub, MLKEM_EK_LEN, 'prekey')
  )
}

function checkId(id: number) {
  if (!Number.isInteger(id) || id < 0 || id > 0x7fffffff)
    throw new ProtocolError('Invalid prekey id')
}

export function signDeviceCert(
  secrets: IdentitySecrets,
  deviceId: string,
  spk: Prekey,
  pqLastResort: Prekey
) {
  return signHybrid(signer(secrets), certMessage(deviceId, spk, pqLastResort))
}

/** Throws unless `cert` signs this device id and these two prekeys. */
export function verifyDeviceCert(
  identity: DecodedIdentity,
  deviceId: string,
  spk: Prekey,
  pqLastResort: Prekey,
  cert: HybridSig
) {
  checkId(spk.id)
  checkId(pqLastResort.id)
  if (!verifyHybrid(verifierOf(identity), certMessage(deviceId, spk, pqLastResort), cert)) {
    throw new ProtocolError('Device certificate is invalid')
  }
}

/* --------------------------- One-time prekeys --------------------------- */

function leafData(deviceId: string, kind: OneTimeKind, id: number, pub: Uint8Array) {
  return lp(label('prekey'), utf8(deviceId), utf8(kind), u32(id), pub)
}

function batchMessage(deviceId: string, batchId: string, root: Uint8Array, count: number) {
  return lp(label('prekey-batch'), utf8(deviceId), utf8(batchId), root, u32(count))
}

/** Throws unless the batch's root is hybrid-signed by `identity` for `deviceId`. */
export function verifyBatch(identity: DecodedIdentity, deviceId: string, batch: PrekeyBatch) {
  const root = fromB64Len(batch.root, 32, 'batch root')
  if (
    !verifyHybrid(
      verifierOf(identity),
      batchMessage(deviceId, batch.id, root, batch.count),
      batch.sig
    )
  ) {
    throw new ProtocolError('Prekey batch signature is invalid')
  }
  return root
}

/** Throws unless `prekey` is in `batch` (whose signature must be checked separately). */
export function verifyOneTimePrekey(
  deviceId: string,
  kind: OneTimeKind,
  prekey: OneTimePrekey,
  batch: PrekeyBatch,
  root: Uint8Array
): Bytes {
  checkId(prekey.id)
  if (prekey.batch !== batch.id) throw new ProtocolError('Prekey batch mismatch')
  if (!Array.isArray(prekey.path) || prekey.path.length > 16)
    throw new ProtocolError('Invalid Merkle path')
  const pub = fromB64Len(prekey.pub, kind === 'opk' ? X25519_LEN : MLKEM_EK_LEN, 'prekey')
  const path = prekey.path.map((h) => fromB64Len(h, 32, 'Merkle path'))
  verifyPath(leafData(deviceId, kind, prekey.id, pub), prekey.index, batch.count, path, root)
  return pub
}

/**
 * Fresh one-time prekeys (`count` X25519 + `count` ML-KEM-1024) in one
 * signed Merkle batch for `deviceId`.
 */
export function generateOneTimePrekeys(secrets: IdentitySecrets, deviceId: string, count: number) {
  const keys: { kind: OneTimeKind; id: number; pub: Bytes; secret: Bytes }[] = []
  for (let i = 0; i < count; i++) {
    const opk = X25519.generate()
    keys.push({ kind: 'opk', id: newPrekeyId(), pub: opk.publicKey, secret: opk.secretKey })
    const pq = MLKEM1024.generate()
    keys.push({ kind: 'pq-opk', id: newPrekeyId(), pub: pq.publicKey, secret: pq.secretKey })
  }

  const { root, paths } = buildTree(keys.map((k) => leafData(deviceId, k.kind, k.id, k.pub)))
  const batchId = toB64(randomBytes(12))
  const batch: PrekeyBatch = {
    id: batchId,
    root: toB64(root),
    count: keys.length,
    sig: signHybrid(signer(secrets), batchMessage(deviceId, batchId, root, keys.length)),
  }

  const upload: OneTimeUpload = { batch, opks: [], pqOpks: [] }
  const keySecrets = { opks: {} as Record<number, Bytes>, pqOpks: {} as Record<number, Bytes> }
  keys.forEach((key, index) => {
    const prekey: OneTimePrekey = {
      id: key.id,
      pub: toB64(key.pub),
      batch: batchId,
      index,
      path: paths[index].map(toB64),
    }
    if (key.kind === 'opk') {
      upload.opks.push(prekey)
      keySecrets.opks[key.id] = key.secret
    } else {
      upload.pqOpks.push(prekey)
      keySecrets.pqOpks[key.id] = key.secret
    }
  })
  return { upload, secrets: keySecrets }
}

/** Every signature and path in a one-time upload (used by the server). */
export function verifyOneTimeUpload(
  identity: DecodedIdentity,
  deviceId: string,
  upload: OneTimeUpload
) {
  const root = verifyBatch(identity, deviceId, upload.batch)
  if (upload.opks.length + upload.pqOpks.length !== upload.batch.count) {
    throw new ProtocolError('Prekey batch is incomplete')
  }
  for (const opk of upload.opks) verifyOneTimePrekey(deviceId, 'opk', opk, upload.batch, root)
  for (const pq of upload.pqOpks) verifyOneTimePrekey(deviceId, 'pq-opk', pq, upload.batch, root)
}

/* --------------------------------- Bundles -------------------------------- */

export type VerifiedBundle = {
  deviceId: string
  identity: DecodedIdentity
  spk: { id: number; pub: Bytes }
  pq: { id: number; pub: Bytes; oneTime: boolean }
  opk?: { id: number; pub: Bytes }
}

/**
 * Checks every signature in a bundle. If `expected` is given (a pinned
 * identity), the bundle must belong to that identity too.
 */
export function verifyBundle(bundle: DeviceBundle, expected?: PublicIdentity): VerifiedBundle {
  if (typeof bundle.deviceId !== 'string' || bundle.deviceId.length > 64) {
    throw new ProtocolError('Invalid device id')
  }
  const identity = verifyIdentity(bundle.identity)
  if (expected && !sameIdentity(expected, bundle.identity)) {
    throw new ProtocolError('Bundle identity does not match the pinned identity')
  }
  verifyDeviceCert(identity, bundle.deviceId, bundle.spk, bundle.pqLastResort, bundle.cert)

  const roots = new Map<string, { batch: PrekeyBatch; root: Bytes }>()
  for (const batch of bundle.batches ?? []) {
    roots.set(batch.id, { batch, root: verifyBatch(identity, bundle.deviceId, batch) })
  }
  const oneTime = (kind: OneTimeKind, prekey: OneTimePrekey) => {
    const found = roots.get(prekey.batch)
    if (!found) throw new ProtocolError('One-time prekey without its signed batch')
    return verifyOneTimePrekey(bundle.deviceId, kind, prekey, found.batch, found.root)
  }

  const pq = bundle.pqOpk
    ? { id: bundle.pqOpk.id, pub: oneTime('pq-opk', bundle.pqOpk), oneTime: true }
    : {
        id: bundle.pqLastResort.id,
        pub: fromB64Len(bundle.pqLastResort.pub, MLKEM_EK_LEN, 'prekey'),
        oneTime: false,
      }
  const opk = bundle.opk ? { id: bundle.opk.id, pub: oneTime('opk', bundle.opk) } : undefined

  return {
    deviceId: bundle.deviceId,
    identity,
    spk: { id: bundle.spk.id, pub: fromB64Len(bundle.spk.pub, X25519_LEN, 'prekey') },
    pq,
    opk,
  }
}

/**
 * A new device: its id, certificate, signed prekey, last-resort PQ prekey
 * and (if `oneTimeCount` > 0) one batch of one-time prekeys of each kind.
 */
export function generateDevice(identity: IdentityKeys, oneTimeCount: number) {
  const deviceId = newDeviceId()
  const spk = X25519.generate()
  const pqLastResort = MLKEM1024.generate()
  const spkPrekey: Prekey = { id: newPrekeyId(), pub: toB64(spk.publicKey) }
  const pqPrekey: Prekey = { id: newPrekeyId(), pub: toB64(pqLastResort.publicKey) }
  const oneTime =
    oneTimeCount > 0 ? generateOneTimePrekeys(identity.secrets, deviceId, oneTimeCount) : null

  const registration: DeviceRegistration = {
    deviceId,
    cert: signDeviceCert(identity.secrets, deviceId, spkPrekey, pqPrekey),
    spk: spkPrekey,
    pqLastResort: pqPrekey,
    oneTime: oneTime?.upload ?? null,
  }
  const secrets: DeviceSecrets = {
    spk: { id: spkPrekey.id, secret: spk.secretKey, pub: spk.publicKey },
    pqLastResort: { id: pqPrekey.id, secret: pqLastResort.secretKey, pub: pqLastResort.publicKey },
    opks: oneTime?.secrets.opks ?? {},
    pqOpks: oneTime?.secrets.pqOpks ?? {},
    madeAt: Date.now(),
  }
  return { registration, secrets }
}

/**
 * New signed prekeys for an existing device, certified by its identity.
 * Without this a device's signed prekey lasts forever, so a device taken
 * later could open every first message sent to it without a one-time key.
 * The old keys move to `previous` and are wiped once their grace is over.
 */
export function rotatePrekeys(
  identity: IdentityKeys,
  deviceId: string,
  secrets: DeviceSecrets,
  now = Date.now()
) {
  const spk = X25519.generate()
  const pq = MLKEM1024.generate()
  const spkPrekey: Prekey = { id: newPrekeyId(), pub: toB64(spk.publicKey) }
  const pqPrekey: Prekey = { id: newPrekeyId(), pub: toB64(pq.publicKey) }
  const previous = [
    { spk: secrets.spk, pqLastResort: secrets.pqLastResort, retiredAt: now },
    ...(secrets.previous ?? []),
  ]
  for (const old of previous.filter((p) => now - p.retiredAt > PREKEY_GRACE_MS)) {
    old.spk.secret.fill(0)
    old.pqLastResort.secret.fill(0)
  }
  const rotated: DeviceSecrets = {
    ...secrets,
    spk: { id: spkPrekey.id, secret: spk.secretKey, pub: spk.publicKey },
    pqLastResort: { id: pqPrekey.id, secret: pq.secretKey, pub: pq.publicKey },
    madeAt: now,
    previous: previous.filter((p) => now - p.retiredAt <= PREKEY_GRACE_MS),
  }
  return {
    secrets: rotated,
    cert: signDeviceCert(identity.secrets, deviceId, spkPrekey, pqPrekey),
    spk: spkPrekey,
    pqLastResort: pqPrekey,
  }
}

/** Whether a device's signed prekeys are due for `rotatePrekeys`. */
export function prekeysDue(secrets: DeviceSecrets, now = Date.now()) {
  return !secrets.madeAt || now - secrets.madeAt >= PREKEY_ROTATION_MS
}

/* ----------------------------- Invitation keys ---------------------------- */

/**
 * Invitations can't use one-time keys: a supply that runs out and is
 * refilled shows that someone real is there, which a decoy can't imitate.
 *
 * Instead a browser uploads `EPOCHS` pairs of keys at once, and the server
 * hands out the one whose turn it is. Everyone's keys change at the same
 * moments, decoys included. Browsers delete a pair once its turn (plus the
 * time an invitation may wait) is over, so a recorded invitation can't be
 * opened after that, even with everything on the device.
 */
export const EPOCH_MS = 28 * 24 * 60 * 60_000
/** About two years. */
export const EPOCHS = 26
/** Invitations wait at most 30 days; the rest is for clocks that are off. */
const EPOCH_GRACE_MS = 33 * 24 * 60 * 60_000

export const epochAt = (now = Date.now()) => Math.floor(now / EPOCH_MS)

/** Which of a browser's keys an epoch uses. The same slot for everyone. */
const slotOf = (epoch: number) => epoch % EPOCHS

export type EpochKeys = { epoch: number; opkId: number; pqId: number }

/** When each uploaded pair has its turn, starting at epoch `first`. */
export function epochSchedule(upload: OneTimeUpload, first: number): EpochKeys[] {
  return Array.from({ length: EPOCHS }, (_, i) => {
    const slot = slotOf(first + i)
    return { epoch: first + i, opkId: upload.opks[slot].id, pqId: upload.pqOpks[slot].id }
  })
}

/** Forgets keys nobody can still be using. Returns what's left of the schedule. */
export function dropOldEpochs(secrets: DeviceSecrets, schedule: EpochKeys[], now = Date.now()) {
  return schedule.filter(({ epoch, opkId, pqId }) => {
    if ((epoch + 1) * EPOCH_MS + EPOCH_GRACE_MS > now) return true
    secrets.opks[opkId]?.fill(0)
    secrets.pqOpks[pqId]?.fill(0)
    delete secrets.opks[opkId]
    delete secrets.pqOpks[pqId]
    return false
  })
}

/** The keys whose turn it is, or null if these don't cover `epoch`. */
export function epochKeys(upload: OneTimeUpload, first: number, epoch = epochAt()) {
  if (epoch < first || epoch >= first + EPOCHS) return null
  const slot = slotOf(epoch)
  return { opk: upload.opks[slot], pqOpk: upload.pqOpks[slot], batches: [upload.batch] }
}

/** Throws unless the upload has one pair per slot, in order. */
export function verifyEpochUpload(
  identity: DecodedIdentity,
  deviceId: string,
  upload: OneTimeUpload | null
): asserts upload is OneTimeUpload {
  if (upload?.opks.length !== EPOCHS || upload.pqOpks.length !== EPOCHS) {
    throw new ProtocolError('Wrong number of invitation keys')
  }
  for (let i = 0; i < EPOCHS; i++) {
    if (upload.opks[i].index !== 2 * i || upload.pqOpks[i].index !== 2 * i + 1) {
      throw new ProtocolError('Invitation keys are out of order')
    }
  }
  verifyOneTimeUpload(identity, deviceId, upload)
}

/** One browser of a decoy: what the server stores and hands out for it. */
export type DecoyDevice = { bundle: DeviceBundle; upload: OneTimeUpload }

/**
 * A decoy: the public half of an account with `devices` browsers, whose
 * private keys are dropped as soon as this returns. The server hands it out
 * for addresses without an account, so asking for keys never reveals which
 * have one, nor (with a realistic count) how many browsers they use.
 */
export function generateDecoys(devices = 1): DecoyDevice[] {
  const identity = generateIdentity()
  const made = Array.from({ length: Math.max(1, devices) }, () => {
    const { registration, secrets } = generateDevice(identity, EPOCHS)
    secrets.spk.secret.fill(0)
    secrets.pqLastResort.secret.fill(0)
    for (const secret of [...Object.values(secrets.opks), ...Object.values(secrets.pqOpks)]) {
      secret.fill(0)
    }
    return {
      bundle: {
        deviceId: registration.deviceId,
        identity: identity.public,
        cert: registration.cert,
        spk: registration.spk,
        pqLastResort: registration.pqLastResort,
      },
      upload: registration.oneTime!,
    }
  })
  identity.secrets.sigSecret.fill(0)
  identity.secrets.dhSecret.fill(0)
  identity.secrets.pqSeed.fill(0)
  return made
}

/** A one-browser decoy (see generateDecoys). */
export function generateDecoy(): DecoyDevice {
  return generateDecoys(1)[0]
}

/** Fingerprint bytes of an identity (safety numbers): all three public keys. */
export function identityBytes(identity: PublicIdentity) {
  const { sig, dh, pq } = decodeIdentity(identity)
  return concat(sig, dh, pq)
}
