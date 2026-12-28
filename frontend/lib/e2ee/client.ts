/**
 * This browser's account keys: setting them up, unlocking them on a new
 * browser, and the keys for receiving invitations. Chats themselves are in
 * shared/chat (see composables/use_chat.ts).
 *
 * All key state changes happen inside one Web Lock per user, so two tabs of
 * the same browser never race on a session: a lost update there would break
 * it for good.
 */
import { type Bytes, fromB64, randomBytes, toB64 } from '@shared/e2ee/bytes'
import {
  EPOCHS,
  type DeviceSecrets,
  type EpochKeys,
  type IdentitySecrets,
  type PublicIdentity,
  dropOldEpochs,
  epochAt,
  epochSchedule,
  generateDevice,
  generateIdentity,
  generateOneTimePrekeys,
  identityFromSecrets,
  sameIdentity,
} from '@shared/e2ee/keys'
import {
  type AccountSecrets,
  type UnlockKind,
  type WrappedBlob,
  formatRecoveryKey,
  newAccountMasterKey,
  newHistoryKey,
  newRecoveryKey,
  parseRecoveryKey,
  unlockMaterial,
  unwrapAmk,
  unwrapSecrets,
  wrapAmk,
  wrapSecrets,
} from '@shared/e2ee/backup'
import type { HybridSig } from '@shared/e2ee/hybrid_sig'
import { DecryptError } from '@shared/e2ee/primitives'
import { deriveMailKeys, signMailKey } from '@shared/e2ee/mail'
import { mailVaultKeys } from '@shared/mail/vault/seal'
import {
  type LoginPublicKey,
  derivePasswordKeys,
  displayPasswordId,
  sameLoginKey,
} from '@shared/e2ee/password'
import type { LocalDevice } from '@shared/e2ee/session'
import { ApiError, api, setDeviceId, setDeviceToken } from '~/lib/http'
import { Keystore, WrongPinError, lastDeviceId, lastDeviceToken } from './keystore'
import { createPasskey, evaluatePasskeys } from './passkey'
import { passwordUnlockMethod } from '../password'

/** Renew invitation keys when fewer turns than this are left (about six months). */
const EPOCHS_LOW = 6

/** 'pin': this iPhone's local data is locked with a PIN (see keystore.ts). */
export type E2eeStatus = 'loading' | 'new' | 'pin' | 'locked' | 'ready'

type LocalAccount = {
  userId: number
  deviceId: string
  identity: PublicIdentity
  identitySecrets: IdentitySecrets
  historyKey: Bytes
  deviceSecrets: DeviceSecrets
  /** When each invitation key has its turn. */
  epochs: EpochKeys[]
}

export type UnlockMethod = {
  id: number
  kind: UnlockKind
  credentialId: string | null
  salt: string
  kdfParams: { iterations?: number }
  wrappedAmk: WrappedBlob
  label: string | null
}

/** The master key, and what it opens. */
type Opened = {
  amk: Bytes
  secrets: AccountSecrets
  identity: { public: PublicIdentity; wrappedSecrets: WrappedBlob; version: number }
}

type IdentityState = { loginKey?: LoginPublicKey | null } & (
  | { identity: null }
  | {
      identity: { public: PublicIdentity; wrappedSecrets: WrappedBlob; version: number }
      unlockMethods: UnlockMethod[]
    }
)

/** Something the user still has, to unlock the master key for a new recovery key. */
export type RecoveryProof =
  | { kind: 'passkey' }
  | { kind: 'password'; password?: string; unlock?: Bytes }
  | { kind: 'recovery'; key: string }

/** What was typed opens nothing. Anything else that goes wrong is some other error. */
export class WrongSecretError extends Error {}

const wrongPassword = () => new WrongSecretError("That password doesn't match")
const wrongRecoveryKey = () => new WrongSecretError("That recovery key doesn't match")

export class E2eeClient {
  status: E2eeStatus = 'loading'
  account: LocalAccount | null = null
  private identityState: IdentityState | null = null

  private constructor(
    readonly user: {
      id: number
      email: string | null
      passwordId: string
      fullName: string | null
    },
    private readonly store: Keystore
  ) {}

  static async open(user: {
    id: number
    email: string | null
    passwordId: string
    fullName: string | null
  }) {
    const client = new E2eeClient(user, await Keystore.open(user.id))
    await client.refresh()
    return client
  }

  /* ------------------------------- Locking ------------------------------- */

  private chain: Promise<unknown> = Promise.resolve()

  withLock<T>(work: () => Promise<T>): Promise<T> {
    const locks = (navigator as Navigator & { locks?: LockManager }).locks
    if (locks) return locks.request(`chatter-e2ee-u${this.user.id}`, work) as Promise<T>
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }

  /* -------------------------------- Status -------------------------------- */

  /**
   * The server's side as it is now. The client lives as long as the app is
   * open, and the password or recovery key can change meanwhile, in Settings
   * or on another device.
   */
  private async loadIdentity() {
    this.identityState = await api<IdentityState>('GET', '/e2ee/identity')
    return this.identityState
  }

  /**
   * Local data goes only when the server says it's over for this device: it
   * was revoked, or encryption was reset. Whatever else is wrong may pass
   * (storage that fails, a server without its data), so it stays until new
   * keys are saved over it (`registerDevice`).
   */
  async refresh() {
    const { identity: server } = await this.loadIdentity()
    if (this.store.locked) return (this.status = server ? 'pin' : 'new')
    let local: LocalAccount | null = null
    try {
      local = await this.store.get<LocalAccount>('account')
    } catch (error) {
      // Storage that failed may work the next time.
      if (!(error instanceof DecryptError)) throw error
      // Sealed with a key that's gone: unlock again.
    }

    if (local && server && sameIdentity(local.identity, server.public)) {
      setDeviceId(local.deviceId)
      try {
        await api('GET', '/e2ee/devices/current')
        await lastDeviceId.set(this.user.id, local.deviceId)
        this.account = local
        this.status = 'ready'
        return this.status
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 428)) throw error
        // This browser's device was revoked (e.g. from another device).
      }
    }
    if (local && server) await this.store.wipe()
    setDeviceId(null)
    this.account = null
    this.status = server ? 'locked' : 'new'
    return this.status
  }

  unlockMethods(): UnlockMethod[] {
    const state = this.identityState
    return state && state.identity ? state.unlockMethods : []
  }

  /* ---------------------------------- PIN ---------------------------------- */

  get hasPin() {
    return this.store.hasPin
  }

  async unlockWithPin(pin: string) {
    try {
      await this.store.unlock(pin)
    } catch (error) {
      // Out of tries: on to the password, passkey or recovery key.
      if (error instanceof WrongPinError && !error.triesLeft) await this.refresh()
      throw error
    }
    await this.refresh()
  }

  /** Gives up this iPhone's local data. Chats come back from the vault. */
  async forgetPin() {
    await this.store.reset()
    await this.refresh()
  }

  setPin(pin: string) {
    this.requireAccount()
    return this.withLock(() => this.store.setPin(pin))
  }

  changePin(current: string, pin: string) {
    return this.withLock(() => this.store.changePin(current, pin))
  }

  removePin(current: string) {
    return this.withLock(() => this.store.removePin(current))
  }

  /* --------------------------------- Setup -------------------------------- */

  /**
   * First setup (or a reset). Returns the recovery key to show the user;
   * nothing is saved until `commit` is called after they've confirmed it.
   */
  prepareSetup() {
    const identity = generateIdentity()
    const historyKey = newHistoryKey()
    const amk = newAccountMasterKey()
    const recovery = newRecoveryKey()
    const userId = String(this.user.id)
    // What this replaces, as the person saw it when they started. If another
    // tab or device sets up keys meanwhile, the server refuses this.
    let expectedVersion = this.identityState?.identity?.version ?? 0

    const commit = async (options: {
      passkey?: boolean
      /** The account password's unlock value (see shared/e2ee/password.ts). */
      passwordUnlock?: Bytes
      /**
       * Creates the account password too. `replace` swaps out a password the
       * user forgot (the keys it unlocked are being replaced anyway).
       */
      login?: { newKey: LoginPublicKey; proof: HybridSig; replace?: boolean }
    }) => {
      const methods: Omit<UnlockMethod, 'id'>[] = []

      const recoverySalt = randomBytes(16)
      methods.push({
        kind: 'recovery',
        credentialId: null,
        salt: toB64(recoverySalt),
        kdfParams: {},
        wrappedAmk: await wrapAmk(amk, userId, 'recovery', recovery, recoverySalt),
        label: 'Recovery key',
      })
      if (options.passkey) methods.push(await this.passkeyMethod(amk))
      if (options.passwordUnlock) {
        methods.push(await passwordUnlockMethod(this.user.id, amk, options.passwordUnlock))
      }

      this.identityState = await api<IdentityState>('PUT', '/e2ee/identity', {
        identity: identity.public,
        wrappedSecrets: await wrapSecrets(amk, userId, { ...identity.secrets, historyKey }),
        unlockMethods: methods,
        expectedVersion,
        login: options.login,
      })
      // If the rest fails, trying again replaces these same keys.
      expectedVersion = this.identityState.identity!.version
      // Behind a PIN whose keys the server knows nothing of any more.
      if (this.store.locked) await this.store.reset()
      await this.registerDevice(identity.secrets, identity.public, historyKey)
    }

    return { recoveryKey: formatRecoveryKey(recovery), commit }
  }

  private async passkeyMethod(amk: Bytes): Promise<Omit<UnlockMethod, 'id'>> {
    const passkey = await createPasskey({
      id: this.user.id,
      account: displayPasswordId(this.user.passwordId),
      name: this.user.fullName ?? displayPasswordId(this.user.passwordId),
    })
    const salt = fromB64(passkey.salt)
    return {
      kind: 'passkey',
      credentialId: passkey.credentialId,
      salt: passkey.salt,
      kdfParams: {},
      wrappedAmk: await wrapAmk(amk, String(this.user.id), 'passkey', passkey.output, salt),
      label: 'Passkey',
    }
  }

  /* -------------------------------- Unlock -------------------------------- */

  async unlockWithPasskey() {
    await this.unlockWithOpened(await this.openWithPasskey())
  }

  private async openWithPasskey() {
    const passkeys = this.unlockMethods().filter((m) => m.kind === 'passkey' && m.credentialId)
    const { credentialId, output } = await evaluatePasskeys(
      passkeys.map((m) => ({ credentialId: m.credentialId!, salt: m.salt }))
    )
    const method = passkeys.find((m) => m.credentialId === credentialId)
    const opened = method && (await this.openAmk(method, output))
    if (!opened) throw new Error("That passkey isn't set up for encryption")
    return opened
  }

  async unlockWithRecoveryKey(text: string) {
    const bytes = parseRecoveryKey(text)
    await this.loadIdentity()
    await this.unlockWithOpened(await this.openWithRecoveryKey(bytes))
  }

  /**
   * The password: the account password's unlock value (Argon2id), or a
   * passphrase method from before passwords were unified (PBKDF2).
   */
  async unlockWithPassword(password: string) {
    await this.loadIdentity()
    await this.unlockWithOpened(await this.openWithPassword(password))
  }

  /** With an unlock value derived at sign-in (no second prompt). */
  async unlockWithPasswordUnlock(unlock: Bytes) {
    await this.loadIdentity()
    await this.unlockWithOpened(await this.openWithUnlock(unlock))
  }

  /** Whether the account has a password (its login key is on the server). */
  hasAccountPassword() {
    return Boolean(this.identityState?.loginKey)
  }

  /**
   * Derives the unlock value for a typed account password, after checking
   * it is the account's password (its login key matches), so a typo can't
   * end up wrapping the keys.
   */
  async passwordUnlockFor(password: string) {
    const { loginKey } = await this.loadIdentity()
    const keys = await derivePasswordKeys(password, this.user.passwordId)
    if (!sameLoginKey(keys.publicKey, loginKey)) {
      throw new WrongSecretError("That isn't your account password")
    }
    return keys.unlock
  }

  /* What opens the master key, for unlocking and for a new recovery key. */

  private async openWithRecoveryKey(bytes: Bytes) {
    const opened = await this.tryMethods('recovery', async () => bytes)
    if (!opened) throw wrongRecoveryKey()
    return opened
  }

  private async openWithUnlock(unlock: Bytes) {
    const opened = await this.tryMethods('password', async () => unlock)
    if (!opened) throw wrongPassword()
    return opened
  }

  private async openWithPassword(password: string) {
    const { unlock, publicKey } = await derivePasswordKeys(password, this.user.passwordId)
    const opened =
      (await this.tryMethods('password', async () => unlock)) ??
      (await this.tryMethods('passphrase', (m) =>
        unlockMaterial('passphrase', password, fromB64(m.salt), m.kdfParams)
      ))
    if (opened) return opened
    if (!sameLoginKey(publicKey, this.identityState?.loginKey)) throw wrongPassword()
    // Right, but set without the old one (it was forgotten, say), so it never got the keys.
    const left = this.recoveryProofs().passkey ? 'passkey or recovery key' : 'recovery key'
    throw new Error(
      `That's your password, but it wasn't linked to your encryption keys when it was set, so it can't unlock your messages. Use your ${left} instead.`
    )
  }

  /**
   * The master key from the first method of this kind that `material` opens,
   * or null if it opens none. Throws if one failed for another reason.
   */
  private async tryMethods(kind: UnlockKind, material: (m: UnlockMethod) => Promise<Bytes>) {
    let problem: unknown = null
    for (const method of this.unlockMethods().filter((m) => m.kind === kind)) {
      try {
        const opened = await this.openAmk(method, await material(method))
        if (opened) return opened
      } catch (error) {
        problem ??= error
      }
    }
    if (problem) throw problem
    return null
  }

  /**
   * The master key from one unlock method, checked against the account's
   * identity. Null if `material` isn't what the method was made with.
   */
  private async openAmk(method: UnlockMethod, material: Bytes): Promise<Opened | null> {
    const state = this.identityState
    if (!state?.identity) throw new Error('Encryption is not set up yet')
    const userId = String(this.user.id)
    const amk = await unwrapAmk(
      userId,
      method.kind,
      material,
      fromB64(method.salt),
      method.wrappedAmk
    ).catch((error) => {
      if (error instanceof DecryptError) return null
      throw error
    })
    if (!amk) return null
    const secrets = await unwrapSecrets(amk, userId, state.identity.wrappedSecrets)
    const identity = identityFromSecrets(secrets)
    if (!sameIdentity(identity.public, state.identity.public)) {
      amk.fill(0)
      throw new Error('The unlocked keys do not match your account')
    }
    return { amk, secrets, identity: state.identity }
  }

  private async unlockWithOpened({ amk, secrets, identity }: Opened) {
    await this.registerDevice(secrets, identity.public, secrets.historyKey)
    // Remember the AMK only long enough to offer adding a passkey here.
    this.lastAmk = amk
  }

  private lastAmk: Bytes | null = null

  /* ----------------------------- Recovery key ----------------------------- */

  /**
   * A new recovery key, after proving it's you with something you still
   * have. Nothing changes until `commit` (after the user saved the key);
   * then the old recovery key stops working. Nothing is re-encrypted: only
   * the master key's recovery wrapper is replaced.
   */
  async prepareNewRecoveryKey(proof: RecoveryProof) {
    await this.loadIdentity()
    const { amk } = await this.openWith(proof)
    const recovery = newRecoveryKey()
    const salt = randomBytes(16)
    let method: Omit<UnlockMethod, 'id'>
    try {
      method = {
        kind: 'recovery',
        credentialId: null,
        salt: toB64(salt),
        kdfParams: {},
        wrappedAmk: await wrapAmk(amk, String(this.user.id), 'recovery', recovery, salt),
        label: 'Recovery key',
      }
    } finally {
      amk.fill(0)
    }

    const commit = async () => {
      this.identityState = await api<IdentityState>('PUT', '/e2ee/recovery-key', { method })
    }
    return { recoveryKey: formatRecoveryKey(recovery), commit }
  }

  /** Which ways of proving it's you this account has. */
  recoveryProofs() {
    const kinds = new Set(this.unlockMethods().map((m) => m.kind))
    return {
      passkey: this.unlockMethods().some((m) => m.kind === 'passkey' && m.credentialId),
      password: kinds.has('password') || kinds.has('passphrase'),
      recovery: kinds.has('recovery'),
    }
  }

  private openWith(proof: RecoveryProof): Promise<Opened> {
    if (proof.kind === 'passkey') return this.openWithPasskey()
    if (proof.kind === 'recovery') return this.openWithRecoveryKey(parseRecoveryKey(proof.key))
    if (proof.unlock) return this.openWithUnlock(proof.unlock)
    return this.openWithPassword(proof.password ?? '')
  }

  /** After unlocking with a recovery key or password: add a passkey too. */
  async addPasskey() {
    if (!this.lastAmk) throw new Error('Unlock again to add a passkey')
    const method = await this.passkeyMethod(this.lastAmk)
    await api('POST', '/e2ee/unlock-methods', { method })
    this.lastAmk = null
    await this.loadIdentity()
  }

  forgetUnlockSecret() {
    this.lastAmk = null
  }

  private async registerDevice(
    identitySecrets: IdentitySecrets,
    identity: PublicIdentity,
    historyKey: Bytes
  ) {
    const keys = identityFromSecrets(identitySecrets)
    const { registration, secrets } = generateDevice(keys, EPOCHS)
    await revokeLastDevice(this.user.id)
    const { epoch, revokeToken } = await api<{ epoch: number; revokeToken?: string }>(
      'POST',
      '/e2ee/devices',
      { name: deviceName(), registration }
    )
    const account: LocalAccount = {
      userId: this.user.id,
      deviceId: registration.deviceId,
      identity,
      identitySecrets,
      historyKey,
      deviceSecrets: secrets,
      epochs: epochSchedule(registration.oneTime!, epoch),
    }
    try {
      await lastDeviceId.set(this.user.id, account.deviceId)
      if (revokeToken) await lastDeviceToken.set(this.user.id, revokeToken)
      await this.store.startOver('account', account)
    } catch (error) {
      // Its keys are lost, so nobody should write to it, and enough of them
      // would push the person's other devices out.
      await revokeDevice(account.deviceId, revokeToken ?? null)
      throw error
    }
    setDeviceId(account.deviceId)
    this.account = account
    this.status = 'ready'
  }

  /** Sign-out: revoke this device on the server and forget everything local. */
  async forgetThisDevice() {
    await revokeLastDevice(this.user.id)
    await this.store.reset()
    this.account = null
  }

  /** The same when the keys were never opened on this page, or need a PIN. */
  static async forgetDeviceOf(userId: number) {
    await revokeLastDevice(userId)
    const store = await Keystore.open(userId)
    await store.reset()
  }

  /* ------------------------------ Invitations ------------------------------ */

  /** What chats are built on, and where this browser keeps their state. */
  forChats(): { account: LocalDevice; store: Keystore } {
    const account = this.requireAccount()
    return {
      account: {
        identity: { public: account.identity, secrets: account.identitySecrets },
        deviceId: account.deviceId,
        secrets: account.deviceSecrets,
      },
      store: this.store,
    }
  }

  /**
   * The public key mail is sealed to on the server, signed by this account
   * (shared/e2ee/mail.ts).
   */
  mailKeyRegistration() {
    const account = this.requireAccount()
    const { public: publicKey } = deriveMailKeys(account.historyKey)
    return {
      publicKey,
      signature: signMailKey(account.identitySecrets, String(this.user.id), publicKey),
    }
  }

  private requireAccount() {
    if (!this.account) throw new Error('Encryption is locked on this browser')
    return this.account
  }

  /**
   * Deletes invitation keys whose turn is over, so old invitations can't be
   * opened anymore, and uploads new ones well before they run out.
   */
  async tidyInvitationKeys() {
    await this.withLock(async () => {
      const account = this.requireAccount()
      const before = account.epochs.length
      account.epochs = dropOldEpochs(account.deviceSecrets, account.epochs)
      const last = Math.max(...account.epochs.map((e) => e.epoch))
      if (last - epochAt() < EPOCHS_LOW) {
        const fresh = generateOneTimePrekeys(account.identitySecrets, account.deviceId, EPOCHS)
        // Private halves first: an invitation could use them right away.
        Object.assign(account.deviceSecrets.opks, fresh.secrets.opks)
        Object.assign(account.deviceSecrets.pqOpks, fresh.secrets.pqOpks)
        account.epochs.push(...epochSchedule(fresh.upload, epochAt()))
        await this.store.put('account', account)
        await api('POST', '/e2ee/devices/current/prekeys', { upload: fresh.upload })
      } else if (account.epochs.length !== before) {
        await this.store.put('account', account)
      }
    })
  }
}

/**
 * The keys to open mail kept encrypted, if this browser holds them: read from
 * this device alone, so mail that's here already opens with no connection.
 * Null while it's locked.
 */
export async function mailKeysOf(userId: number, client: E2eeClient | null) {
  const history = await historyKeyOf(userId, client)
  return history && deriveMailKeys(history)
}

/** The keys to the vault with this account's Private mail, the same way. */
export async function mailVaultKeysOf(userId: number, client: E2eeClient | null) {
  const history = await historyKeyOf(userId, client)
  return history && mailVaultKeys(history)
}

async function historyKeyOf(userId: number, client: E2eeClient | null) {
  let account = client?.user.id === userId ? client.account : null
  if (!account) {
    const store = await Keystore.openExisting(userId)
    if (!store || store.locked) return null
    account = await store.get<LocalAccount>('account').catch(() => null)
  }
  return account?.historyKey ?? null
}

/** Revokes the device this browser registered before, if any. Never fails. */
async function revokeLastDevice(userId: number) {
  try {
    const id = await lastDeviceId.get(userId)
    if (!id) return
    if (!(await revokeDevice(id, (await lastDeviceToken.get(userId)) ?? null))) return
    await lastDeviceId.forget(userId)
    await lastDeviceToken.forget(userId)
  } catch {
    // Storage failed: the server retires old devices by itself.
  }
}

/**
 * Whether it worked: not if it was already revoked, or we're offline. A
 * browser may always revoke itself, which the secret it got when it
 * registered proves (the id alone doesn't: any session can list the ids).
 */
async function revokeDevice(id: string, token: string | null) {
  setDeviceId(id)
  setDeviceToken(token)
  try {
    await api('DELETE', `/e2ee/devices/${encodeURIComponent(id)}`)
    return true
  } catch {
    return false
  } finally {
    setDeviceId(null)
    setDeviceToken(null)
  }
}

/** "Chrome on macOS"-style label for the device list. */
function deviceName() {
  const ua = navigator.userAgent
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser'
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'unknown OS'
  return `${browser} on ${os}`
}
