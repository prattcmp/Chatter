/**
 * Sending a message that waits in the vault, now or later, making sure that
 * only one of the person's devices does. Everything written in a Private
 * mailbox goes out this way.
 *
 * The order is what makes it safe:
 * 1. Sign in at the mail server. If that fails, nothing happened yet: another
 *    device may, or this one later.
 * 2. Claim the message, with a claim made for this attempt alone. The vault
 *    gives it to one device: it takes a change only from whoever has the
 *    message's latest state (MailVault.claim). An attempt that ends without a
 *    word (the app was closed) is never picked up again, not even by the same
 *    device.
 * 3. Hand it over. Until the last three bytes the mail server can't have taken
 *    it. From then on, if its answer doesn't come, nobody can tell.
 * 4. Note how it went. The device keeps that until it has reached the vault.
 *
 * If nobody can tell, it's "unsure". Its Message-ID was fixed before the first
 * attempt, so a copy turning up in the mailbox's Sent folder settles it
 * (Courier.add). Otherwise its owner is asked, and nothing more goes out until
 * they've said.
 */
import { fromUtf8, randomBytes, toB64 } from '../../e2ee/bytes.js'
import { MailServerError, joinBytes, mailProblem } from '../device/host.js'
import { SendUnknownError } from '../device/smtp.js'
import type { Outgoing } from '../device/write_message.js'
import { composedHtmlForSending } from '../message_html.js'
import type { MailVault } from '../vault/vault.js'
import { discard } from './litter.js'
import type { BodyRecord, FileRecord, MessageRecord, Sending } from './records.js'
import { blobsOf } from './take_in.js'

/** How long a device has for one attempt, from when it claimed the message. */
export const SEND_WITHIN_MS = 8 * 60_000
/** A claim that has been there this long, by a watching device's own clock: nobody knows how it went. */
export const SILENT_MS = 12 * 60_000

export type Attempt =
  | { state: 'sent' }
  /** The mail server refused it: it's in Drafts, with the reason. */
  | { state: 'refused' }
  /** It may have gone. Its owner is asked. */
  | { state: 'unsure' }
  /** Another device has it, or it was changed or cancelled. */
  | { state: 'gone' }
  /** Nothing went. It's still to be sent, by this device or another. */
  | { state: 'waiting'; problem: string | null }

const waits = ({ folder, sending }: MessageRecord) =>
  folder === 'scheduled' && sending !== null && sending.claim === null && !sending.unsure

/** What a mailbox has to send by now, the longest due first. */
export function dueFrom(vault: MailVault, mailbox: string, now = Date.now()) {
  return [...vault.all<MessageRecord>('message')]
    .filter(([, m]) => m.mailbox === mailbox && waits(m) && Date.parse(m.sending!.at) <= now)
    .sort(([, a], [, b]) => a.sending!.at.localeCompare(b.sending!.at))
    .map(([name]) => name)
}

/** When the next message is due (ms since 1970), or null. */
export function nextDue(vault: MailVault, mailbox?: string) {
  let next: number | null = null
  for (const [, message] of vault.all<MessageRecord>('message')) {
    if (!waits(message) || (mailbox && message.mailbox !== mailbox)) continue
    const at = Date.parse(message.sending!.at)
    if (next === null || at < next) next = at
  }
  return next
}

/** Nothing to wake a phone for any more. If this gets lost, one is woken for nothing. */
export function dropWake(vault: MailVault, sending: Sending | null) {
  if (sending?.wake) void vault.ask('wake/clear', { ids: [sending.wake] }).catch(() => undefined)
}

/** What a message says, from wherever the vault has it. */
export async function bodyOf(vault: MailVault, { body }: Pick<MessageRecord, 'body'>) {
  if (typeof body !== 'string') return body
  const found = await vault.getBlobs([body], { keep: true })
  const bytes = found.get(body)
  if (!bytes) throw new Error('This message isn’t complete yet. Try again in a moment.')
  return JSON.parse(fromUtf8(bytes)) as BodyRecord
}

/** A file, whole. */
export async function fileOf(vault: MailVault, { blob, parts }: FileRecord) {
  const names = Array.from({ length: parts }, (_, part) => `${blob}/${part}`)
  const found = await vault.getBlobs(names)
  return joinBytes(
    names.map((name) => {
      const bytes = found.get(name)
      if (!bytes) throw new Error('This file isn’t complete yet. Try again in a moment.')
      return bytes
    })
  )
}

/** The message, written out to go, with all its parts from the vault. */
export async function outgoingOf(
  vault: MailVault,
  message: MessageRecord
): Promise<Omit<Outgoing, 'date'> & { bcc: NonNullable<Outgoing['bcc']> }> {
  const { from, to, cc, bcc, subject, messageId } = message
  if (!from || !messageId) throw new Error('It has no sender.')
  const body = await bodyOf(vault, message)
  const files = await Promise.all(
    message.files.map(async (file) => ({
      filename: file.filename,
      contentType: file.contentType,
      contentId: file.contentId,
      content: await fileOf(vault, file),
    }))
  )
  return {
    ...{ from, to, cc, bcc, subject, messageId, files },
    replyTo: [],
    text: body.text,
    html: composedHtmlForSending(body.html ?? ''),
    inReplyTo: body.inReplyTo,
    references: body.references,
  }
}

/** Claims whose answer from the server was lost, by message: if one did reach it, it's this device's. */
const lostClaims = new WeakMap<MailVault, Map<string, string>>()

/** Whether this attempt has the message. Null: not known, the server can't be reached. */
async function claimed(vault: MailVault, name: string, claim: string): Promise<boolean | null> {
  const holds = () => vault.get<MessageRecord>(name)?.sending?.claim === claim
  try {
    return await vault.claim<MessageRecord>(name, (now) =>
      waits(now) ? { ...now, sending: { ...now.sending!, claim } } : null
    )
  } catch {
    try {
      await vault.sync()
      return holds()
    } catch {
      return null
    }
  }
}

/**
 * One attempt. `connect` signs in at the mail server; what it gives sends the
 * message, calling `last` right before the server could take it.
 */
export async function attempt(
  vault: MailVault,
  name: string,
  connect: () => Promise<{
    /** The message as it was claimed. Until `last` is called, a failure means that nothing went. */
    send(
      message: MessageRecord,
      last: () => void
    ): Promise<{
      date: Date
      keepCopy: () => Promise<void>
      /** If the provider gave it another than it was handed. */
      messageId?: string
    }>
    close(): void
  }>
): Promise<Attempt> {
  let session
  try {
    session = await connect()
  } catch (error) {
    if (!(error instanceof MailServerError)) throw error
    return { state: 'waiting', problem: mailProblem(error, 'outgoing') }
  }
  /** Notes how it went, here at once and in the vault as soon as it can be reached. */
  const note = async (change: Partial<MessageRecord>) => {
    const now = vault.get<MessageRecord>(name)
    if (now) vault.set(name, { ...now, ...change })
    await vault.save()
    await vault.flush().catch(() => undefined)
  }
  try {
    const before = Date.now() + SEND_WITHIN_MS
    const lost = own(lostClaims, vault)
    const earlier = lost.get(name)
    const claim = earlier ?? toB64(randomBytes(18))
    const mine =
      earlier && vault.get<MessageRecord>(name)?.sending?.claim === earlier
        ? true
        : await claimed(vault, name, claim)
    if (mine === null) {
      lost.set(name, claim)
      return { state: 'waiting', problem: OFFLINE }
    }
    lost.delete(name)
    if (!mine) return { state: 'gone' }
    const message = vault.get<MessageRecord>(name)!
    const { sending } = message
    dropWake(vault, sending)
    let sent
    try {
      sent = await session.send(message, () => {
        if (Date.now() > before) throw new MailServerError('timeout')
      })
    } catch (error) {
      if (error instanceof SendUnknownError) {
        await note({ sending: { ...sending!, unsure: true } })
        return { state: 'unsure' }
      }
      const problem = mailProblem(error, 'outgoing')
      if (error instanceof MailServerError && error.kind === 'said') {
        const why = problem.charAt(0).toUpperCase() + problem.slice(1)
        const failed = { folder: 'drafts', sending: null, sendError: why.slice(0, 500) } as const
        await note({ ...failed, quiet: false })
        return { state: 'refused' }
      }
      await note({ sending: { ...sending!, claim: null } })
      return { state: 'waiting', problem }
    }
    if (message.quiet) {
      vault.set(name, null)
      discard(vault, blobsOf(message))
      await vault.save()
      await vault.flush().catch(() => undefined)
      return { state: 'sent' }
    }
    await note({
      folder: 'sent',
      sending: null,
      sendError: null,
      isRead: true,
      date: sent.date.toISOString(),
      ...(sent.messageId && { messageId: sent.messageId }),
    })
    // It has gone, whatever happens to the copy.
    await sent.keepCopy().catch(() => undefined)
    return { state: 'sent' }
  } finally {
    session.close()
  }
}

const OFFLINE = 'Chatter didn’t answer. It goes out once this device is connected.'

/** When this device first saw each claim that's still there. */
const watchedClaims = new WeakMap<MailVault, Map<string, { claim: string; since: number }>>()

/** What's remembered for a vault, for as long as it's open. */
function own<T>(all: WeakMap<MailVault, Map<string, T>>, vault: MailVault) {
  if (!all.has(vault)) all.set(vault, new Map())
  return all.get(vault)!
}

/** Attempts gone silent: whoever claimed them hasn't said how they went, so their owner is asked. */
export async function settleSilent(vault: MailVault, now = Date.now()) {
  const watched = own(watchedClaims, vault)
  const open = new Set<string>()
  for (const [name, { folder, sending }] of [...vault.all<MessageRecord>('message')]) {
    if (folder !== 'scheduled' || !sending?.claim || sending.unsure) continue
    open.add(name)
    const { claim } = sending
    const seen = watched.get(name)
    if (seen?.claim !== claim) watched.set(name, { claim, since: now })
    else if (now - seen.since > SILENT_MS) {
      await vault.claim<MessageRecord>(name, (message) =>
        message.sending?.claim === claim
          ? { ...message, sending: { ...message.sending, unsure: true } }
          : null
      )
    }
  }
  for (const name of watched.keys()) if (!open.has(name)) watched.delete(name)
}
