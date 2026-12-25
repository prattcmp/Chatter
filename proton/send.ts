/**
 * Sending a message a mail app handed to SMTP, the way Proton's clients
 * send (go-proton-api message_send.go): a draft encrypted to the sending
 * address, attachments uploaded encrypted, then per recipient either the
 * session keys encrypted to their Proton keys (end-to-end) or, for
 * addresses outside Proton, the session keys themselves so Proton can
 * deliver it as normal mail.
 */
import { simpleParser, type AddressObject } from 'mailparser'
import type * as openpgp from 'openpgp'
import type { ProtonAccount } from './account.js'
import {
  type SessionKey,
  decryptSessionKey,
  encryptArmored,
  encryptSessionKey,
  encryptSplit,
  newSessionKey,
  readPublicKeys,
  signDetached,
} from './crypto.js'

const SCHEME = { internal: 1, clear: 4 } as const
const SIGNATURE = { none: 0, detached: 1 } as const
const RECIPIENT_INTERNAL = 1
const KEY_ACTIVE = 2

export class SendError extends Error {
  constructor(
    message: string,
    /** An SMTP reply code for the client. */
    readonly code = 554
  ) {
    super(message)
    this.name = 'SendError'
  }
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

function list(value: AddressObject | AddressObject[] | undefined) {
  return [value ?? []]
    .flat()
    .flatMap((group) => group.value)
    .filter((entry) => entry.address)
    .map((entry) => ({ Name: entry.name ?? '', Address: entry.address! }))
}

/**
 * Sends `raw` from `account` to the SMTP envelope's recipients. Returns the
 * Proton id of the sent message.
 */
export async function sendRaw(
  account: ProtonAccount,
  envelope: { from: string; to: string[] },
  raw: Buffer
) {
  const parsed = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true })
  const fromHeader = list(parsed.from)[0]?.Address ?? envelope.from
  const sender = account.sendingAddress(fromHeader) ?? account.sendingAddress(envelope.from)
  if (!sender) {
    throw new SendError(`${fromHeader} isn't one of this Proton account's sending addresses.`, 553)
  }
  const signer = sender.keys[0]
  const ownKey = signer.toPublic()

  const to = list(parsed.to)
  const cc = list(parsed.cc)
  const shown = new Set([...to, ...cc].map((a) => a.Address.toLowerCase()))
  const recipients = [...new Set(envelope.to.map((r) => r.toLowerCase()))]
  if (!recipients.length) throw new SendError('No recipients.', 554)
  const bcc = recipients.filter((r) => !shown.has(r)).map((Address) => ({ Name: '', Address }))

  const html = typeof parsed.html === 'string' && parsed.html ? parsed.html : null
  const mimeType = html ? 'text/html' : 'text/plain'
  const body = html ?? parsed.text ?? ''
  const messageId = parsed.messageId?.trim()

  // 1. The draft.
  const draft = await account.client.createDraft({
    Message: {
      Subject: parsed.subject ?? '',
      Sender: {
        Name: list(parsed.from)[0]?.Name || sender.address.DisplayName,
        Address: sender.address.Email,
      },
      ToList: to,
      CCList: cc,
      BCCList: bcc,
      Body: await encryptArmored(body, signer),
      MIMEType: mimeType,
      Unread: 0,
      ...(messageId ? { ExternalID: messageId.replace(/^<|>$/g, '') } : {}),
    },
    AttachmentKeyPackets: [],
  })

  // 2. Attachments, each under its own session key.
  const attachmentKeys = new Map<string, SessionKey>()
  for (const file of parsed.attachments ?? []) {
    const data = new Uint8Array(file.content)
    const sessionKey = await newSessionKey([ownKey])
    const filename = file.filename ?? 'attachment'
    const split = await encryptSplit(data, sessionKey, [ownKey], null, filename)
    const uploaded = await account.client.uploadAttachment({
      MessageID: draft.ID,
      Filename: filename,
      MIMEType: file.contentType || 'application/octet-stream',
      Disposition: file.contentDisposition === 'inline' && file.cid ? 'inline' : 'attachment',
      ContentID: file.cid ?? '',
      KeyPackets: split.keyPackets,
      DataPacket: split.dataPacket,
      Signature: await signDetached(data, signer),
    })
    // What Proton stored is what recipients will get: read its key back.
    attachmentKeys.set(
      uploaded.ID,
      uploaded.KeyPackets
        ? await decryptSessionKey(
            new Uint8Array(Buffer.from(uploaded.KeyPackets, 'base64')),
            sender.keys
          )
        : sessionKey
    )
  }

  // 3. The body under a session key we keep.
  const bodyKey = await newSessionKey([ownKey])
  const encryptedBody = await encryptSplit(body, bodyKey, [ownKey], signer)

  // 4. One package for everyone (one MIME type), each recipient by kind.
  const addresses: Record<string, unknown> = {}
  let type = 0
  let anyClear = false
  for (const email of recipients) {
    let keys: openpgp.PublicKey[] = []
    let internal = false
    try {
      const found = await account.client.publicKeys(email)
      internal = found.RecipientType === RECIPIENT_INTERNAL
      if (internal) {
        const usable = found.Keys.filter((k) => k.Flags & KEY_ACTIVE)
        keys = await readPublicKeys(
          (usable.length ? usable : found.Keys).slice(0, 1).map((k) => k.PublicKey)
        )
      }
    } catch {
      // Unknown to Proton: an outside address.
    }
    if (internal && keys.length) {
      const attachmentKeyPackets: Record<string, string> = {}
      for (const [id, key] of attachmentKeys)
        attachmentKeyPackets[id] = b64(await encryptSessionKey(key, keys))
      addresses[email] = {
        Type: SCHEME.internal,
        Signature: SIGNATURE.detached,
        BodyKeyPacket: b64(await encryptSessionKey(bodyKey, keys)),
        AttachmentKeyPackets: attachmentKeyPackets,
      }
      type |= SCHEME.internal
    } else {
      addresses[email] = { Type: SCHEME.clear, Signature: SIGNATURE.none }
      type |= SCHEME.clear
      anyClear = true
    }
  }

  const sessionKeyJson = (key: SessionKey) => ({ Key: b64(key.data), Algorithm: key.algorithm })
  const pkg: Record<string, unknown> = {
    Addresses: addresses,
    MIMEType: mimeType,
    Type: type,
    Body: b64(encryptedBody.dataPacket),
  }
  if (anyClear) {
    pkg.BodyKey = sessionKeyJson(bodyKey)
    pkg.AttachmentKeys = Object.fromEntries(
      [...attachmentKeys].map(([id, key]) => [id, sessionKeyJson(key)])
    )
  }

  const sent = await account.client.sendDraft(draft.ID, [pkg])
  if (messageId) account.rememberSent(messageId, sent.ID)
  await account.noteMessage(sent.ID).catch(() => undefined)
  return sent.ID
}
