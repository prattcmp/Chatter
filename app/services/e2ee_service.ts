import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { sqlTime, transact } from '#services/database'
import logger from '@adonisjs/core/services/logger'
import type User from '#models/user'
import E2eeDecoyBundle from '#models/e2ee_decoy_bundle'
import E2eeDevice from '#models/e2ee_device'
import E2eeIdentity from '#models/e2ee_identity'
import E2eeUnlockMethod, { type UnlockKind } from '#models/e2ee_unlock_method'
import {
  type DeviceBundle,
  type DeviceRegistration,
  type OneTimeUpload,
  type PublicIdentity,
  epochAt,
  epochKeys,
  generateDecoys,
  type DecoyDevice,
  verifyDeviceCert,
  verifyEpochUpload,
  verifyIdentity,
} from '#shared/e2ee/keys'

/** Request header naming the caller's device (browser). */
export const DEVICE_HEADER = 'x-chatter-device'
/** The secret a browser got when it registered (see EncryptionController.revokeDevice). */
export const DEVICE_TOKEN_HEADER = 'x-chatter-device-token'

/** Most devices (browsers) one account can have at once. */
export const MAX_DEVICES_PER_USER = 10
/** Passkeys one account can unlock with. */
export const MAX_PASSKEYS_PER_USER = 20
/** Decoys kept ready, so assigning one never costs key generation time. */
const DECOY_POOL_SIZE = 20

export class E2eeError extends Error {
  constructor(
    message: string,
    readonly status = 422
  ) {
    super(message)
  }
}

export type UnlockMethodInput = {
  kind: UnlockKind
  credentialId?: string | null
  salt: string
  kdfParams: Record<string, unknown>
  wrappedAmk: { iv: string; ct: string }
  label?: string | null
}

/**
 * Server side of end-to-end encryption. It stores and hands out public
 * keys and ciphertext; it never sees a private key or a plaintext.
 *
 * It stores account keys, which protect two things: invitations to chats
 * (FrontDoorService) and the vault with everything else (VaultService).
 */
export default class E2eeService {
  /* ------------------------------ Identities ------------------------------ */

  static identityOf(userId: number) {
    return E2eeIdentity.find(userId)
  }

  static async identityState(user: User) {
    const identity = await E2eeIdentity.find(user.id)
    // The user's own login public key, so the browser can check a typed
    // password before wrapping keys with it.
    const loginKey = user.loginPublicKey
    if (!identity) return { identity: null, loginKey }
    const methods = await E2eeUnlockMethod.query().where('userId', user.id).orderBy('id')
    return {
      identity: {
        public: identity.publicIdentity,
        wrappedSecrets: JSON.parse(identity.wrappedSecrets),
        version: identity.version,
      },
      unlockMethods: methods.map((m) => this.serializeUnlockMethod(m)),
      loginKey,
    }
  }

  static serializeUnlockMethod(m: E2eeUnlockMethod) {
    return {
      id: m.id,
      kind: m.kind,
      credentialId: m.credentialId,
      salt: m.salt,
      kdfParams: JSON.parse(m.kdfParams),
      wrappedAmk: JSON.parse(m.wrappedAmk),
      label: m.label,
    }
  }

  /**
   * First setup, or a reset (new identity: all devices are revoked, and the
   * old vault can no longer be found or decrypted).
   * `expectedVersion` makes concurrent setups from two tabs safe.
   */
  static async setIdentity(
    user: User,
    input: {
      identity: PublicIdentity
      wrappedSecrets: unknown
      unlockMethods: UnlockMethodInput[]
      expectedVersion: number
    }
  ) {
    verifyIdentity(input.identity)
    if (!input.unlockMethods.some((m) => m.kind === 'recovery')) {
      throw new E2eeError('A recovery key is required')
    }

    await transact(async (trx) => {
      const existing = await E2eeIdentity.query({ client: trx }).where('userId', user.id).first()
      const currentVersion = existing?.version ?? 0
      if (currentVersion !== input.expectedVersion) {
        throw new E2eeError('Encryption was set up from another tab. Reload to continue.', 409)
      }

      if (existing) {
        await E2eeDevice.query({ client: trx })
          .where('userId', user.id)
          .whereNull('revokedAt')
          .update({ revokedAt: sqlTime(DateTime.now()) })
        await trx.from('e2ee_unlock_methods').where('user_id', user.id).delete()
        await existing.useTransaction(trx).delete()
      }

      await E2eeIdentity.create(
        {
          userId: user.id,
          ikSigPub: input.identity.sig,
          ikDhPub: input.identity.dh,
          ikPqPub: input.identity.pq,
          binding: JSON.stringify(input.identity.binding),
          wrappedSecrets: JSON.stringify(input.wrappedSecrets),
          version: currentVersion + 1,
        },
        { client: trx }
      )
      for (const method of input.unlockMethods) {
        await this.insertUnlockMethod(user, method, trx)
      }
    })
  }

  static async insertUnlockMethod(user: User, method: UnlockMethodInput, trx?: any) {
    return E2eeUnlockMethod.create(
      {
        userId: user.id,
        kind: method.kind,
        credentialId: method.credentialId ?? null,
        salt: method.salt,
        kdfParams: JSON.stringify(method.kdfParams ?? {}),
        wrappedAmk: JSON.stringify(method.wrappedAmk),
        label: method.label ?? null,
      },
      trx ? { client: trx } : undefined
    )
  }

  /**
   * Swaps every recovery key for `method` in one transaction, so there is
   * never a moment with none (or with the old one still working).
   */
  static async replaceRecoveryKey(user: User, method: UnlockMethodInput) {
    if (method.kind !== 'recovery') throw new E2eeError('Expected a recovery key')
    if (!(await this.identityOf(user.id))) throw new E2eeError('Set up encryption first', 409)
    await transact(async (trx) => {
      await trx
        .from('e2ee_unlock_methods')
        .where('user_id', user.id)
        .where('kind', 'recovery')
        .delete()
      await this.insertUnlockMethod(user, method, trx)
    })
  }

  /**
   * Adds a passkey to unlock with. Recovery keys and passwords are only set
   * with the identity or replaced as a whole (they need the confirmation
   * those routes ask for), so a borrowed session can't add one of its own or
   * pile up entries. Capped so the list stays usable.
   */
  static async addPasskey(user: User, method: UnlockMethodInput) {
    if (method.kind !== 'passkey') throw new E2eeError('Only passkeys can be added here', 422)
    if (!(await this.identityOf(user.id))) throw new E2eeError('Set up encryption first', 409)
    const passkeys = await E2eeUnlockMethod.query()
      .where('userId', user.id)
      .where('kind', 'passkey')
      .count('* as total')
    if (Number(passkeys[0].$extras.total) >= MAX_PASSKEYS_PER_USER) {
      throw new E2eeError(`You can have up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove one first.`)
    }
    return this.insertUnlockMethod(user, method)
  }

  /** Never removes the last recovery key. */
  static async deleteUnlockMethod(user: User, id: number) {
    const method = await E2eeUnlockMethod.query().where('userId', user.id).where('id', id).first()
    if (!method) throw new E2eeError('Not found', 404)
    if (method.kind === 'recovery') {
      const recoveries = await E2eeUnlockMethod.query()
        .where('userId', user.id)
        .where('kind', 'recovery')
        .count('* as total')
      if (Number(recoveries[0].$extras.total) <= 1) {
        throw new E2eeError('Keep at least one recovery key')
      }
    }
    await method.delete()
  }

  /* -------------------------------- Devices ------------------------------- */

  /** The caller's device, from the `X-Chatter-Device` header. */
  static async currentDevice(user: User, publicId: string | undefined) {
    if (!publicId) return null
    const device = await E2eeDevice.query()
      .where('publicId', publicId)
      .where('userId', user.id)
      .whereNull('revokedAt')
      .first()
    if (device && (!device.lastSeenAt || device.lastSeenAt < DateTime.now().minus({ hours: 1 }))) {
      device.lastSeenAt = DateTime.now()
      await device.save()
    }
    return device
  }

  static async registerDevice(
    user: User,
    registration: DeviceRegistration,
    name: string,
    revokeTokenHash: string | null = null
  ) {
    const identity = await E2eeIdentity.find(user.id)
    if (!identity) throw new E2eeError('Set up encryption first', 409)

    const ik = verifyIdentity(identity.publicIdentity)
    try {
      verifyDeviceCert(
        ik,
        registration.deviceId,
        registration.spk,
        registration.pqLastResort,
        registration.cert
      )
      verifyEpochUpload(ik, registration.deviceId, registration.oneTime)
    } catch (error) {
      throw new E2eeError((error as Error).message)
    }
    if (await E2eeDecoyBundle.findBy('deviceId', registration.deviceId)) {
      throw new E2eeError('Device id already in use')
    }

    // Full: the devices used least recently make room (often deleted apps).
    // If one is still around, it just has to unlock again.
    const active = await E2eeDevice.query()
      .where('userId', user.id)
      .whereNull('revokedAt')
      .orderBy('lastSeenAt', 'desc')
      .orderBy('id', 'desc')
    for (const device of active.slice(MAX_DEVICES_PER_USER - 1)) {
      await this.revokeDevice(user, device.publicId)
    }

    const oneTime = registration.oneTime!
    return db.transaction(async (trx) => {
      const created = await E2eeDevice.create(
        {
          publicId: registration.deviceId,
          userId: user.id,
          name,
          cert: JSON.stringify(registration.cert),
          spkId: registration.spk.id,
          spkPub: registration.spk.pub,
          pqId: registration.pqLastResort.id,
          pqPub: registration.pqLastResort.pub,
          lastSeenAt: DateTime.now(),
          epoch: epochAt(),
          revokeTokenHash,
        },
        { client: trx }
      )
      await this.insertUpload(created, oneTime, trx)
      return created
    })
  }

  /** Replaces a browser's invitation keys before they run out. */
  static async renewKeys(user: User, device: E2eeDevice, upload: OneTimeUpload) {
    const identity = await E2eeIdentity.findOrFail(user.id)
    try {
      verifyEpochUpload(verifyIdentity(identity.publicIdentity), device.publicId, upload)
    } catch (error) {
      throw new E2eeError((error as Error).message)
    }
    await db.transaction(async (trx) => {
      await trx.from('e2ee_prekey_batches').where('device_id', device.id).delete()
      await this.insertUpload(device, upload, trx)
      device.useTransaction(trx)
      device.epoch = epochAt()
      await device.save()
    })
  }

  /** Stored whole: nothing is ever taken out of it. */
  private static insertUpload(device: E2eeDevice, upload: OneTimeUpload, trx: any) {
    return trx
      .table('e2ee_prekey_batches')
      .insert({ device_id: device.id, upload: JSON.stringify(upload) })
  }

  /** What to encrypt an invitation with. Browsers whose keys ran out are left out. */
  static async bundlesOf(userId: number): Promise<DeviceBundle[]> {
    const identity = await E2eeIdentity.find(userId)
    const devices = await E2eeDevice.query()
      .where('userId', userId)
      .whereNull('revokedAt')
      .orderBy('id')
    const uploads = await db.from('e2ee_prekey_batches').whereIn(
      'device_id',
      devices.map((d) => d.id)
    )
    return devices.flatMap((device) => {
      const row = uploads.find((u) => u.device_id === device.id)
      const keys = row && epochKeys(JSON.parse(row.upload), device.epoch)
      if (!identity || !keys) return []
      return {
        deviceId: device.publicId,
        identity: identity.publicIdentity,
        cert: JSON.parse(device.cert),
        spk: { id: device.spkId, pub: device.spkPub },
        pqLastResort: { id: device.pqId, pub: device.pqPub },
        ...keys,
      }
    })
  }

  static async listDevices(user: User) {
    return E2eeDevice.query().where('userId', user.id).whereNull('revokedAt').orderBy('createdAt')
  }

  /** A new secret for a device to prove itself with, and what to store. */
  static newRevokeToken() {
    const token = randomBytes(32).toString('base64url')
    return { token, hash: createHash('sha256').update(token).digest('hex') }
  }

  /**
   * Whether `token` is the secret `publicId` got when it registered, so the
   * request really comes from that browser. Devices registered before the
   * secret existed have none and never match.
   */
  static async isDeviceToken(user: User, publicId: string, token: string | undefined) {
    if (!token) return false
    const device = await E2eeDevice.query()
      .where('publicId', publicId)
      .where('userId', user.id)
      .whereNull('revokedAt')
      .first()
    if (!device?.revokeTokenHash) return false
    const expected = Buffer.from(device.revokeTokenHash, 'hex')
    const actual = createHash('sha256').update(token).digest()
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  }

  /** Revoking drops its keys and waiting invitations. */
  static async revokeDevice(user: User, publicId: string) {
    const device = await E2eeDevice.query()
      .where('publicId', publicId)
      .where('userId', user.id)
      .whereNull('revokedAt')
      .first()
    if (!device) return false
    await db.transaction(async (trx) => {
      device.useTransaction(trx)
      device.revokedAt = DateTime.now()
      await device.save()
      await trx.from('e2ee_prekey_batches').where('device_id', device.id).delete()
      await trx.from('chat_invitations').where('recipient_device_id', device.id).delete()
    })
    return true
  }

  /* -------------------------------- Decoys -------------------------------- */

  /**
   * The decoy for `key` (an address): taken from the ready pool on first use
   * and the same from then on, like a real account's browsers would be.
   */
  static async decoyFor(key: string): Promise<DeviceBundle[]> {
    const existing = await E2eeDecoyBundle.findBy('email', key)
    const current = existing && this.openDecoy(existing)
    if (current) return current
    if (existing) await existing.delete() // two years old: its keys ran out

    for (let attempt = 0; attempt < 3; attempt++) {
      const free =
        (await E2eeDecoyBundle.query().whereNull('email').orderBy('id', 'desc').first()) ??
        (await this.newDecoy())
      try {
        const claimed = await db
          .from('e2ee_decoy_bundles')
          .where('id', free.id)
          .whereNull('email')
          .update({ email: key })
        const bundles = Number(claimed) === 1 && this.openDecoy(free)
        if (bundles) {
          this.refillDecoyPoolSoon()
          return bundles
        }
      } catch {
        // Another request gave this address a decoy first: use that one.
        return this.openDecoy(await E2eeDecoyBundle.findByOrFail('email', key))!
      }
    }
    throw new Error('Could not assign a decoy')
  }

  /** Its browsers' bundles, or null once its keys have run out. */
  private static openDecoy(row: E2eeDecoyBundle): DeviceBundle[] | null {
    const stored = JSON.parse(row.bundle) as DecoyDevice | { devices: DecoyDevice[] }
    // Decoys made before multi-browser decoys hold one browser, unwrapped.
    const devices = 'devices' in stored ? stored.devices : [stored]
    const bundles = devices.map(({ bundle, upload }) => {
      const keys = epochKeys(upload, row.epoch)
      return keys && { ...bundle, ...keys }
    })
    return bundles.every(Boolean) ? (bundles as DeviceBundle[]) : null
  }

  /**
   * How many browsers a new decoy has: as many as a randomly picked real
   * account uses now, so the count alone doesn't tell decoys apart.
   */
  static async decoyDeviceCount() {
    const active = () => db.from('e2ee_devices').whereNull('revoked_at')
    const [{ total }] = await active().countDistinct('user_id as total')
    if (!Number(total)) return 1
    const [picked] = await active()
      .select('user_id')
      .count('* as devices')
      .groupBy('user_id')
      .orderBy('user_id')
      .offset(crypto.getRandomValues(new Uint32Array(1))[0] % Number(total))
      .limit(1)
    return Math.min(Math.max(Number(picked?.devices) || 1, 1), MAX_DEVICES_PER_USER)
  }

  private static async newDecoy() {
    const devices = generateDecoys(await this.decoyDeviceCount())
    return E2eeDecoyBundle.create({
      email: null,
      deviceId: devices[0].bundle.deviceId,
      bundle: JSON.stringify({ devices }),
      epoch: epochAt(),
    })
  }

  private static refilling = false

  static refillDecoyPoolSoon() {
    if (this.refilling) return
    this.refilling = true
    setImmediate(() => {
      this.refillDecoyPool()
        .catch((error) => logger.warn({ err: error }, 'Could not refill the decoy pool'))
        .finally(() => (this.refilling = false))
    })
  }

  static async refillDecoyPool(target = DECOY_POOL_SIZE) {
    const [{ total }] = await db.from('e2ee_decoy_bundles').whereNull('email').count('* as total')
    for (let i = Number(total); i < target; i++) await this.newDecoy()
  }
}
