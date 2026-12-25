/**
 * Proton's SRP login (secure remote password), so the account password
 * never leaves this process: the API only gets a proof that we know it.
 *
 * A port of github.com/ProtonMail/go-srp (MIT), checked against vectors
 * from that library (tests/fixtures/proton_srp_vectors.json). Numbers are
 * little-endian byte strings of BIT_LENGTH bits, as Proton sends them.
 */
import { createHash, randomBytes } from 'node:crypto'
import bcrypt from 'bcryptjs'
import * as openpgp from 'openpgp'

export const BIT_LENGTH = 2048
const BYTES = BIT_LENGTH / 8

/** Signs every SRP modulus Proton hands out (go-srp's modulusPubkey). */
export const MODULUS_KEY = `-----BEGIN PGP PUBLIC KEY BLOCK-----

xjMEXAHLgxYJKwYBBAHaRw8BAQdAFurWXXwjTemqjD7CXjXVyKf0of7n9Ctm
L8v9enkzggHNEnByb3RvbkBzcnAubW9kdWx1c8J3BBAWCgApBQJcAcuDBgsJ
BwgDAgkQNQWFxOlRjyYEFQgKAgMWAgECGQECGwMCHgEAAPGRAP9sauJsW12U
MnTQUZpsbJb53d0Wv55mZIIiJL2XulpWPQD/V6NglBd96lZKBmInSXX/kXat
Sv+y0io+LR8i2+jV+AbOOARcAcuDEgorBgEEAZdVAQUBAQdAeJHUz1c9+KfE
kSIgcBRE3WuXC4oj5a2/U3oASExGDW4DAQgHwmEEGBYIABMFAlwBy4MJEDUF
hcTpUY8mAhsMAAD/XQD8DxNI6E78meodQI+wLsrKLeHn32iLvUqJbVDhfWSU
WO4BAMcm1u02t4VKw++ttECPt+HUgPUq5pqQWe5Q2cW4TMsE
=Y4Mw
-----END PGP PUBLIC KEY BLOCK-----`

/* ------------------------------ Byte helpers ------------------------------ */

const BCRYPT_ALPHABET = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/** bcrypt's base64: its own alphabet, no padding. */
export function bcryptBase64(bytes: Uint8Array) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    const chunk = (a << 16) | (b << 8) | c
    const chars = i + 2 < bytes.length ? 4 : i + 1 < bytes.length ? 3 : 2
    for (let j = 0; j < chars; j++) out += BCRYPT_ALPHABET[(chunk >> (18 - 6 * j)) & 63]
  }
  return out
}

function concat(...parts: Uint8Array[]) {
  return new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part))))
}

const utf8 = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'))
const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'))

/** Little-endian bytes to a number. */
export function toBig(bytes: Uint8Array) {
  let hex = ''
  for (let i = bytes.length - 1; i >= 0; i--) hex += bytes[i].toString(16).padStart(2, '0')
  return hex ? BigInt(`0x${hex}`) : 0n
}

/** A number to `length` little-endian bytes. */
export function fromBig(value: bigint, length = BYTES) {
  const out = new Uint8Array(length)
  let rest = value
  for (let i = 0; i < length; i++) {
    out[i] = Number(rest & 0xffn)
    rest >>= 8n
  }
  return out
}

function bitLength(value: bigint) {
  return value === 0n ? 0 : value.toString(2).length
}

function modPow(base: bigint, exponent: bigint, modulus: bigint) {
  let result = 1n
  let b = ((base % modulus) + modulus) % modulus
  let e = exponent
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus
    e >>= 1n
    b = (b * b) % modulus
  }
  return result
}

const mod = (value: bigint, modulus: bigint) => ((value % modulus) + modulus) % modulus

/** Four SHA-512s of the data with a counter: 256 bytes (go-srp's expandHash). */
export function expandHash(data: Uint8Array) {
  return concat(
    ...[0, 1, 2, 3].map((n) =>
      createHash('sha512')
        .update(concat(data, new Uint8Array([n])))
        .digest()
    )
  )
}

/* -------------------------------- Hashing --------------------------------- */

/** bcrypt with cost 10, as `$2y$` (what Proton's servers and go-srp use). */
function bcryptHash(password: Uint8Array, encodedSalt: string) {
  // bcryptjs only writes $2a$/$2b$, the same function as $2y$. It also
  // re-encodes the salt it decoded, while Proton's Go bcrypt repeats the
  // salt as given: with a hex salt (auth versions 1 and 2) the last
  // character differs. So the output gets the given salt back.
  const salt = encodedSalt.slice(0, 22)
  const hashed = bcrypt.hashSync(Buffer.from(password).toString('utf8'), `$2a$10$${salt}`)
  return utf8(`$2y$10$${salt}${hashed.slice(29)}`)
}

/** The hash of the mailbox password that unlocks the user's keys (srp.MailboxPassword). */
export function mailboxPassword(password: string, keySalt: Uint8Array) {
  return Buffer.from(bcryptHash(utf8(password), bcryptBase64(keySalt))).toString('utf8')
}

/** The passphrase of the user's private keys: the last 31 characters of the bcrypt hash. */
export function keyPassphrase(password: string, keySaltB64: string) {
  return mailboxPassword(password, fromB64(keySaltB64)).slice(-31)
}

function cleanUserName(name: string) {
  return name.replace(/[-._]/g, '').toLowerCase()
}

/** The SRP "x" for each auth version Proton has used (go-srp HashPassword). */
export function hashPassword(
  version: number,
  password: string,
  userName: string,
  salt: Uint8Array,
  modulus: Uint8Array
) {
  const v1 = (pass: Uint8Array, name: string) => {
    const prehashed = createHash('md5').update(utf8(name.toLowerCase())).digest('hex')
    return expandHash(concat(bcryptHash(pass, prehashed.slice(0, 22)), modulus))
  }
  switch (version) {
    case 4:
    case 3:
      return expandHash(
        concat(bcryptHash(utf8(password), bcryptBase64(concat(salt, utf8('proton')))), modulus)
      )
    case 2:
      return v1(utf8(password), cleanUserName(userName))
    case 1:
      return v1(utf8(password), userName)
    case 0: {
      const prehashed = createHash('sha512')
        .update(concat(utf8(userName.toLowerCase()), utf8(password)))
        .digest('base64')
      return v1(utf8(prehashed), userName)
    }
    default:
      throw new Error(`Proton asked for an SRP version this bridge doesn't know (${version}).`)
  }
}

/* --------------------------------- Modulus -------------------------------- */

let modulusKey: Promise<openpgp.PublicKey> | null = null

/**
 * The modulus inside Proton's signed message, once the signature checks out
 * against MODULUS_KEY. Anything after the signature is refused, as go-srp does.
 */
export async function verifiedModulus(signed: string) {
  const trimmed = signed.trim()
  if (!trimmed.endsWith('-----END PGP SIGNATURE-----')) {
    throw new Error('pm-srp: extra data after modulus')
  }
  modulusKey ??= openpgp.readKey({ armoredKey: MODULUS_KEY })
  const message = await openpgp.readCleartextMessage({ cleartextMessage: trimmed })
  const { data, signatures } = await openpgp.verify({
    message,
    verificationKeys: await modulusKey,
  })
  try {
    await signatures[0]?.verified
  } catch {
    throw new Error('pm-srp: invalid modulus signature')
  }
  if (!signatures.length) throw new Error('pm-srp: invalid modulus signature')
  return fromB64(String(data).trim())
}

/* ---------------------------------- Proofs -------------------------------- */

export type Proofs = {
  clientEphemeral: Uint8Array
  clientProof: Uint8Array
  expectedServerProof: Uint8Array
}

function multiplier(modulus: bigint) {
  const k = mod(toBig(expandHash(concat(fromBig(2n), fromBig(modulus)))), modulus)
  if (k <= 1n || k >= modulus - 1n) throw new Error('pm-srp: SRP multiplier is out of bounds')
  return k
}

function checkParams(serverEphemeral: bigint, modulus: bigint) {
  if (bitLength(modulus) !== BIT_LENGTH) throw new Error('go-srp: SRP modulus has incorrect size')
  if (modulus % 8n !== 3n) throw new Error('go-srp: SRP modulus is not 3 mod 8')
  if (serverEphemeral <= 1n || serverEphemeral >= modulus - 1n) {
    throw new Error('go-srp: SRP server ephemeral is out of bounds')
  }
  // 2^((N-1)/2) = -1 (mod N): N is prime given (N-1)/2 is, and 2 generates the group.
  if (modPow(2n, modulus >> 1n, modulus) !== modulus - 1n) {
    throw new Error('pm-srp: SRP modulus is not prime')
  }
}

/** A random client secret in [2·BIT_LENGTH, N-1), big-endian random bytes (as Go's rand.Int). */
function randomSecret(modulus: bigint) {
  for (;;) {
    const candidate = BigInt(`0x${randomBytes(BYTES).toString('hex')}`)
    if (candidate > BigInt(BIT_LENGTH * 2) && candidate < modulus - 1n) return candidate
  }
}

/**
 * The client's proofs for one login. `secret` is only for tests that
 * replay go-srp's vectors.
 */
export function generateProofs(
  modulusBytes: Uint8Array,
  serverEphemeralBytes: Uint8Array,
  hashedPassword: Uint8Array,
  secret?: bigint
): Proofs {
  const modulus = toBig(modulusBytes)
  const serverEphemeral = toBig(serverEphemeralBytes)
  checkParams(serverEphemeral, modulus)

  let clientSecret: bigint
  let clientEphemeral: Uint8Array
  let scramble: bigint
  do {
    clientSecret = secret ?? randomSecret(modulus)
    clientEphemeral = fromBig(modPow(2n, clientSecret, modulus))
    scramble = toBig(expandHash(concat(clientEphemeral, serverEphemeralBytes)))
  } while (scramble === 0n && secret === undefined)

  const k = multiplier(modulus)
  const x = toBig(hashedPassword)
  const base = mod(serverEphemeral - mod(modPow(2n, x, modulus) * k, modulus), modulus)
  const exponent = mod(scramble * x + clientSecret, modulus - 1n)
  const shared = fromBig(modPow(base, exponent, modulus))

  const clientProof = expandHash(concat(clientEphemeral, serverEphemeralBytes, shared))
  const expectedServerProof = expandHash(concat(clientEphemeral, clientProof, shared))
  return { clientEphemeral, clientProof, expectedServerProof }
}

/** Everything a login needs from /auth/v4/info, worked into proofs. */
export async function proofsForLogin(info: {
  Version: number
  Modulus: string
  ServerEphemeral: string
  Salt: string
  username: string
  password: string
}) {
  const modulus = await verifiedModulus(info.Modulus)
  const salt = info.Version >= 3 ? fromB64(info.Salt) : new Uint8Array()
  const hashed = hashPassword(info.Version, info.password, info.username, salt, modulus)
  return generateProofs(modulus, fromB64(info.ServerEphemeral), hashed)
}

/* ------------------------------ Server (tests) ---------------------------- */

/**
 * The server half (go-srp server.go), for the fake Proton API in tests and
 * for checking the client against it.
 */
export class SrpServer {
  private readonly modulus: bigint
  private readonly secret: bigint
  private readonly verifier: bigint
  readonly ephemeral: Uint8Array

  constructor(modulusBytes: Uint8Array, verifierBytes: Uint8Array, secret?: bigint) {
    this.modulus = toBig(modulusBytes)
    this.verifier = toBig(verifierBytes)
    this.secret = secret ?? randomSecret(this.modulus)
    const k = multiplier(this.modulus)
    this.ephemeral = fromBig(
      mod(k * this.verifier + modPow(2n, this.secret, this.modulus), this.modulus)
    )
  }

  static verifier(password: string, salt: Uint8Array, modulus: Uint8Array) {
    const x = toBig(hashPassword(4, password, '', salt, modulus))
    return fromBig(modPow(2n, x, toBig(modulus)))
  }

  /** The server proof, or null when the client's proof is wrong. */
  verify(clientEphemeralBytes: Uint8Array, clientProof: Uint8Array) {
    const clientEphemeral = toBig(clientEphemeralBytes)
    if (clientEphemeral <= 1n || clientEphemeral >= this.modulus - 1n) return null
    const scramble = toBig(expandHash(concat(clientEphemeralBytes, this.ephemeral)))
    if (scramble === 0n) return null
    const base = mod(clientEphemeral * modPow(this.verifier, scramble, this.modulus), this.modulus)
    const shared = fromBig(modPow(base, this.secret, this.modulus))
    const expected = expandHash(concat(clientEphemeralBytes, this.ephemeral, shared))
    if (!Buffer.from(expected).equals(Buffer.from(clientProof))) return null
    return expandHash(concat(clientEphemeralBytes, clientProof, shared))
  }
}
