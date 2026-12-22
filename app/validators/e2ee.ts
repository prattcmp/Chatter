import vine from '@vinejs/vine'

/**
 * Shapes only. Signatures and key lengths are checked cryptographically in
 * E2eeService (with the same code the browser uses, from shared/e2ee).
 */
export const b64 = (max: number) =>
  vine
    .string()
    .maxLength(max)
    .regex(/^[A-Za-z0-9_-]+$/)

const prekeyId = () => vine.number().withoutDecimals().min(0).max(0x7fffffff)

/** Ed25519 (86 chars) + ML-DSA-87 (6170 chars) signatures, base64url. */
export const hybridSig = () => vine.object({ ed: b64(100), pq: b64(6200) })

/** Signed and last-resort prekeys (covered by the device certificate). */
const prekey = () => vine.object({ id: prekeyId(), pub: b64(2200) })

const oneTimePrekey = () =>
  vine.object({
    id: prekeyId(),
    pub: b64(2200),
    batch: b64(32),
    index: vine.number().withoutDecimals().min(0).max(1023),
    path: vine.array(b64(64)).maxLength(16),
  })

/** One signed Merkle batch of one-time prekeys (at most 100 of each kind). */
const oneTimeUpload = () =>
  vine.object({
    batch: vine.object({
      id: b64(32),
      root: b64(64),
      count: vine.number().withoutDecimals().min(1).max(200),
      sig: hybridSig(),
    }),
    opks: vine.array(oneTimePrekey()).maxLength(100),
    pqOpks: vine.array(oneTimePrekey()).maxLength(100),
  })

const identity = () =>
  vine.object({
    sig: b64(64),
    dh: b64(64),
    // ML-DSA-87 public key: 2592 bytes = 3456 base64url chars.
    pq: b64(3500),
    binding: hybridSig(),
  })

/** A login public key: Ed25519 (43 chars) + ML-DSA-87 (3456 chars), base64url. */
export const loginKey = () => vine.object({ ed: b64(64), pq: b64(3500) })

const wrappedBlob = () => vine.object({ iv: b64(32), ct: b64(512) })

export const unlockMethod = () =>
  vine.object({
    kind: vine.enum(['passkey', 'recovery', 'password'] as const),
    credentialId: b64(1024).nullable().optional(),
    salt: b64(64),
    kdfParams: vine.object({
      iterations: vine.number().withoutDecimals().min(600_000).max(10_000_000).optional(),
    }),
    wrappedAmk: wrappedBlob(),
    label: vine.string().trim().maxLength(64).nullable().optional(),
  })

export const identityValidator = vine.create({
  identity: identity(),
  wrappedSecrets: wrappedBlob(),
  unlockMethods: vine.array(unlockMethod()).minLength(1).maxLength(10),
  expectedVersion: vine.number().withoutDecimals().min(0),
  /**
   * Creates the account password at the same time: its public login key and
   * a signature over the 'set' nonce. An account that already has a
   * password replaces it only with `replace` (the user forgot it), since the
   * keys it unlocked are being replaced anyway.
   */
  login: vine
    .object({ newKey: loginKey(), proof: hybridSig(), replace: vine.boolean().optional() })
    .optional(),
})

export const unlockMethodValidator = vine.create({
  method: unlockMethod(),
})

export const deviceValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(64),
  registration: vine.object({
    deviceId: b64(32),
    cert: hybridSig(),
    spk: prekey(),
    pqLastResort: prekey(),
    oneTime: oneTimeUpload().nullable(),
  }),
})

export const prekeysValidator = vine.create({
  upload: oneTimeUpload(),
})
