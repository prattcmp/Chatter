/**
 * Sends a message that waits on the Chatter server for one of its owner's
 * devices to send it, making sure that no other also does (SealedOutbox on
 * the server). Everything goes this way, sent now or later.
 *
 * The order is what makes it safe:
 * 1. Sign in at the mail server. If that fails, nothing happened yet: another
 *    device may, or this one later.
 * 2. Claim the message, with a claim made for this attempt alone. An attempt
 *    that ends without a word (the app was closed) is never picked up again,
 *    not even by the same device.
 * 3. Hand it over. Until the last three bytes the mail server can't have taken
 *    it. From then on, if its answer doesn't come, nobody can tell.
 * 4. Tell the Chatter server how it went. Until that has worked, the app keeps
 *    the report and tries again (`unreported`), and sends nothing meanwhile.
 */
import { randomBytes, toB64 } from '../../e2ee/bytes.js'
import { SEND_WITHIN_MS } from '../courier.js'
import type { Chatter } from './courier_api.js'
import { MailServerError, mailProblem } from './host.js'
import { SendUnknownError } from './smtp.js'

/** Which message, and as it was when this device got it: `salt` changes with it. */
export type Waiting = { id: number; salt: string }

/** How an attempt went, for the Chatter server. */
export type Report = { say: 'sent' | 'release' | 'unsure'; body: Record<string, unknown> }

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
  | { state: 'unreported'; id: number; report: Report }

/** Asked again at once if no answer came. Longer waits are up to the app. */
const TRIES = 3

async function post(chatter: Chatter, path: string, body: unknown) {
  for (let times = 1; ; times++) {
    try {
      const reply = await chatter.request('POST', `/api/mail/courier/outbox/${path}`, body)
      if (reply.status < 500 && reply.status !== 429) return reply
    } catch {
      // Not reached, or its answer was lost.
    }
    if (times === TRIES) return null
  }
}

/** Tells the Chatter server how an attempt went, now or once it can be reached. */
export async function tell(chatter: Chatter, id: number, report: Report): Promise<Attempt> {
  const reply = await post(chatter, `${id}/${report.say}`, report.body)
  // Signed out for the moment: the message stays claimed, and the report is kept.
  if (!reply || reply.status === 401) return { state: 'unreported', id, report }
  if (report.say === 'sent') return { state: 'sent' }
  if (report.say === 'unsure') return { state: 'unsure' }
  if (reply.status >= 300) return { state: 'gone' }
  return report.body.error === null ? { state: 'waiting', problem: null } : { state: 'refused' }
}

/**
 * One attempt. `connect` signs in at the mail server; what it gives sends the
 * message, calling `last` right before the server could take it.
 */
export async function attempt(
  chatter: Chatter,
  { id, salt }: Waiting,
  connect: () => Promise<{
    send(last: () => void): Promise<{
      date: Date
      keepCopy: () => Promise<void>
      /** Hashed, if the provider gave it another than it was handed. */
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
  try {
    const claim = toB64(randomBytes(18))
    const before = Date.now() + SEND_WITHIN_MS
    const claimed = await post(chatter, `${id}/claim`, { claim, salt })
    // Whether it has the claim isn't known: given back, or it would look like it's going.
    if (!claimed) return await tell(chatter, id, { say: 'release', body: { claim, error: null } })
    if (claimed.status >= 300) {
      const { code } = (claimed.body ?? {}) as { code?: string }
      const early = code === 'E_NOT_YET'
      if (!early && claimed.status !== 401) return { state: 'gone' }
      return { state: 'waiting', problem: early ? null : SIGNED_OUT }
    }
    let sent
    try {
      sent = await session.send(() => {
        if (Date.now() > before) throw new MailServerError('timeout')
      })
    } catch (error) {
      if (error instanceof SendUnknownError) {
        return await tell(chatter, id, { say: 'unsure', body: { claim } })
      }
      const refused = error instanceof MailServerError && error.kind === 'said'
      const why = refused ? mailProblem(error, 'outgoing') : null
      const told = await tell(chatter, id, {
        say: 'release',
        body: { claim, error: why && why.charAt(0).toUpperCase() + why.slice(1) },
      })
      return told.state === 'waiting' ? { ...told, problem: mailProblem(error, 'outgoing') } : told
    }
    const told = await tell(chatter, id, {
      say: 'sent',
      body: {
        claim,
        date: sent.date.toISOString(),
        ...(sent.messageId && { messageId: sent.messageId }),
      },
    })
    // It has gone, whatever happens to the copy.
    await sent.keepCopy().catch(() => undefined)
    return told
  } finally {
    session.close()
  }
}

const SIGNED_OUT = 'this device is signed out of Chatter. Open the Email tab.'
