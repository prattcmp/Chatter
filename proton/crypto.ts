/**
 * The OpenPGP side of the bridge: unlocking the account's keys, and
 * encrypting and decrypting messages and attachments the way Proton's own
 * clients do (go-proton-api's keyring.go, message_send_types.go).
 */
import * as openpgp from 'openpgp'
import type { ProtonAddress, ProtonKey } from './api.js'
import { keyPassphrase } from './srp.js'

/**
 * openpgp.js picks SEIPDv2 only when every recipient key says it supports
 * it, and Proton's keys only say so where Proton reads it: the defaults
 * match what Proton's own web client sends.
 */
export type SessionKey = { data: Uint8Array; algorithm: string }

/** An address's unlocked keys, primary first. */
export type AddressKeys = { address: ProtonAddress; keys: openpgp.PrivateKey[] }

export class KeyUnlockError extends Error {
  constructor(message = 'Wrong mailbox password: the account’s keys did not unlock.') {
    super(message)
    this.name = 'KeyUnlockError'
  }
}

/* --------------------------------- Unlock --------------------------------- */

async function unlock(armored: string, passphrase: string) {
  const privateKey = await openpgp.readPrivateKey({ armoredKey: armored })
  return openpgp.decryptKey({ privateKey, passphrase })
}

const activeFirst = (keys: ProtonKey[]) =>
  keys.filter((key) => key.Active).sort((a, b) => b.Primary - a.Primary)

/**
 * The passphrase of the user's keys, from the mailbox password (in
 * one-password mode, the login password) and the primary key's salt.
 */
export function userKeyPass(
  password: string,
  userKeys: ProtonKey[],
  salts: { ID: string; KeySalt: string | null }[]
) {
  const primary = activeFirst(userKeys)[0]
  const salt = salts.find((entry) => entry.ID === primary?.ID)?.KeySalt
  // Accounts from before key salts use the password itself.
  return salt ? keyPassphrase(password, salt) : password
}

/** The user's keys, unlocked with the passphrase (userKeyPass). */
export async function unlockUserKeys(userKeys: ProtonKey[], keyPass: string) {
  const unlocked: openpgp.PrivateKey[] = []
  for (const key of activeFirst(userKeys)) {
    try {
      unlocked.push(await unlock(key.PrivateKey, keyPass))
    } catch {}
  }
  if (!unlocked.length) throw new KeyUnlockError()
  return unlocked
}

/**
 * An address's keys. Newer ones are locked with a random token, encrypted
 * to the user's keys and signed by them; older ones with the key passphrase.
 */
export async function unlockAddressKeys(
  address: ProtonAddress,
  userKeys: openpgp.PrivateKey[],
  keyPass: string
): Promise<AddressKeys> {
  const keys: openpgp.PrivateKey[] = []
  for (const key of activeFirst(address.Keys)) {
    try {
      let passphrase = keyPass
      if (key.Token && key.Signature) {
        const { data: token } = await openpgp.decrypt({
          message: await openpgp.readMessage({ armoredMessage: key.Token }),
          decryptionKeys: userKeys,
          format: 'binary',
        })
        const verification = await openpgp.verify({
          message: await openpgp.createMessage({ binary: token as Uint8Array }),
          signature: await openpgp.readSignature({ armoredSignature: key.Signature }),
          verificationKeys: userKeys.map((k) => k.toPublic()),
        })
        await verification.signatures[0]?.verified
        passphrase = Buffer.from(token as Uint8Array).toString('utf8')
      }
      keys.push(await unlock(key.PrivateKey, passphrase))
    } catch {}
  }
  return { address, keys }
}

/* ------------------------------ Decryption -------------------------------- */

/** A message body (armored), as bytes. */
export async function decryptBody(armored: string, keys: openpgp.PrivateKey[]) {
  const { data } = await openpgp.decrypt({
    message: await openpgp.readMessage({ armoredMessage: armored }),
    decryptionKeys: keys,
    format: 'binary',
  })
  return data as Uint8Array
}

/** An attachment: its key packets (base64, from the message) and data packet. */
export async function decryptAttachment(
  keyPacketsB64: string,
  dataPacket: Uint8Array,
  keys: openpgp.PrivateKey[]
) {
  const binaryMessage = new Uint8Array(
    Buffer.concat([Buffer.from(keyPacketsB64, 'base64'), Buffer.from(dataPacket)])
  )
  const { data } = await openpgp.decrypt({
    message: await openpgp.readMessage({ binaryMessage }),
    decryptionKeys: keys,
    format: 'binary',
  })
  return data as Uint8Array
}

/* ------------------------------ Encryption -------------------------------- */

/** A new session key the given keys can all read. */
export async function newSessionKey(keys: openpgp.PublicKey[]): Promise<SessionKey> {
  const key = await openpgp.generateSessionKey({ encryptionKeys: keys })
  return { data: key.data, algorithm: key.algorithm }
}

/**
 * Splits a binary OpenPGP message into its key packets and its data
 * packet. openpgp.js writes the encrypted packet back as a lazy stream, so
 * the data packet is taken as the bytes after the key packets: encrypt()
 * writes them in that order.
 */
export async function split(binary: Uint8Array) {
  const message = await openpgp.readMessage({ binaryMessage: binary })
  const keyPackets = message.packets
    .filterByTag(openpgp.enums.packet.publicKeyEncryptedSessionKey)
    .write() as Uint8Array
  const dataPacket = binary.subarray(keyPackets.length)
  // A new-format SEIPD (tag 18, 0xd2) or AEAD (tag 20, 0xd4) packet, or the layout isn't ours.
  if (![0xd2, 0xd4].includes(dataPacket[0])) {
    throw new Error('Unexpected OpenPGP layout while splitting a message')
  }
  return { keyPackets, dataPacket: new Uint8Array(dataPacket) }
}

/**
 * Encrypts and signs with a session key we keep, so it can be handed to
 * recipients (sending) without decrypting anything back.
 */
export async function encryptSplit(
  data: Uint8Array | string,
  sessionKey: SessionKey,
  encryptTo: openpgp.PublicKey[],
  signWith: openpgp.PrivateKey | null,
  filename?: string
) {
  const message =
    typeof data === 'string'
      ? await openpgp.createMessage({ text: data })
      : await openpgp.createMessage({ binary: data, filename })
  const encrypted = await openpgp.encrypt({
    message,
    encryptionKeys: encryptTo,
    signingKeys: signWith ?? undefined,
    sessionKey: { data: sessionKey.data, algorithm: sessionKey.algorithm as 'aes256' },
    format: 'binary',
  })
  return split(encrypted as Uint8Array)
}

/** Armored, encrypted to and signed by the address's primary key (drafts, imports). */
export async function encryptArmored(data: Uint8Array | string, key: openpgp.PrivateKey) {
  const message =
    typeof data === 'string'
      ? await openpgp.createMessage({ text: data })
      : await openpgp.createMessage({ binary: data })
  return (await openpgp.encrypt({
    message,
    encryptionKeys: key.toPublic(),
    signingKeys: key,
  })) as string
}

/** A detached signature, binary (attachments). */
export async function signDetached(data: Uint8Array, key: openpgp.PrivateKey) {
  return (await openpgp.sign({
    message: await openpgp.createMessage({ binary: data }),
    signingKeys: key,
    detached: true,
    format: 'binary',
  })) as Uint8Array
}

/** A session key, encrypted to a recipient's keys: their key packet (binary). */
export async function encryptSessionKey(sessionKey: SessionKey, keys: openpgp.PublicKey[]) {
  return (await openpgp.encryptSessionKey({
    data: sessionKey.data,
    algorithm: sessionKey.algorithm as 'aes256',
    encryptionKeys: keys,
    format: 'binary',
  })) as Uint8Array
}

/** The session key in a key packet we can decrypt (attachments already uploaded). */
export async function decryptSessionKey(keyPackets: Uint8Array, keys: openpgp.PrivateKey[]) {
  const [key] = await openpgp.decryptSessionKeys({
    message: await openpgp.readMessage({ binaryMessage: keyPackets }),
    decryptionKeys: keys,
  })
  if (!key?.algorithm) throw new Error('Could not read the attachment’s session key')
  return { data: key.data, algorithm: key.algorithm } satisfies SessionKey
}

export async function readPublicKeys(armored: string[]) {
  return Promise.all(armored.map((armoredKey) => openpgp.readKey({ armoredKey })))
}
