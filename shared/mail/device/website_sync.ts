/**
 * The website's turn at a mailbox, for as long as it's open and signed in at
 * the provider: new mail from the Inbox, sealed before it goes to the Chatter
 * server, and what was changed in Chatter, changed there too.
 *
 * It does less than the apps (sync.ts): only the Inbox's newest messages, no
 * older mail and no other folders. What it brings in has no UID. An app that
 * looks later finds the same message by its Message-ID, and adds one.
 */
import { MAX_SOURCE, type Marks, type WebsiteChange } from '../courier.js'
import { deviceHash } from '../../e2ee/mail.js'
import { noteOn, rulesFor } from './bring_in.js'
import { type Chatter, CourierApi, CourierRefused } from './courier_api.js'
import { mailProblem } from './host.js'
import type { Attempt, Waiting } from './outbox.js'
import { attempt } from './outbox.js'
import type { Found, ProviderApi } from './provider_api.js'
import { readMessage } from './read_message.js'
import { type SealingKeys, Sealer } from './seal_message.js'
import type { SyncOutcome } from './sync.js'
import { writeMessage, type Outgoing } from './write_message.js'

/** Pages of 50, at most, in one turn. */
const PAGES = 4

export type WebsiteMailbox = {
  accountId: number
  /** Opens a message kept here, for its Message-ID. Null: it can't be opened, or has none. */
  messageIdOf(id: number): Promise<string | null>
  /** Text in any character set, as Host.decode. */
  decode(bytes: Uint8Array, charset: string): string
}

export async function syncInbox(
  provider: ProviderApi,
  chatter: Chatter,
  keys: SealingKeys,
  mailbox: WebsiteMailbox
): Promise<SyncOutcome> {
  const api = new CourierApi(chatter, mailbox.accountId)
  let start
  try {
    start = await api.beginWebsite()
  } catch (error) {
    if (error instanceof CourierRefused && error.code === 'E_MAILBOX_BUSY') {
      return { fetched: 0, busy: true, more: false, problem: null }
    }
    throw error
  }
  const sealer = new Sealer(keys)
  let fetched = 0
  let problem: string | null = null
  let { messages: messagesLeft, bytes: bytesLeft } = start.room
  const since = Date.parse(start.since)

  /** False: the person's synced mail is full. */
  const bringIn = async (found: Found) => {
    const history = found.at < since
    if (history && messagesLeft !== null && messagesLeft-- <= 0) return true
    const source = await provider.source(found.id)
    if (bytesLeft !== null && (bytesLeft -= source.length) < 0) return false
    const large = source.length > MAX_SOURCE
    const message = readMessage(source, mailbox)
    if (large) message.files = []
    const { upload, files } = await sealer.seal(message, noteOn(message.files, large))
    // The provider's word for it, the same as it's looked up by.
    const messageId = deviceHash(keys.hashKey, found.messageId!)
    const stored = await api.storeFound({
      ...upload,
      messageId,
      size: source.length,
      marks: marksOf(found),
      history,
      ...(history
        ? { rules: [], waiting: [] }
        : await rulesFor(start.rules, message, mailbox.accountId)),
    })
    for (const { index, id } of stored.files) await api.storeFile(id, files[index])
    fetched++
    return true
  }

  try {
    // First, so what's there isn't taken for newer than what was done here.
    for (const change of start.changes) await make(provider, api, mailbox, change)
    let next: string | null = null
    for (let page = 0; page < PAGES; page++) {
      const { messages, next: after } = await provider.inbox(next)
      const strangers = await compare(api, keys, messages)
      // Oldest first, so the newest shows on top.
      let full = false
      for (const found of strangers.sort((a, b) => a.at - b.at)) {
        if (!(await bringIn(found))) full = true
        if (full) break
      }
      if (full) {
        problem =
          'Your synced mail is full. New mail waits on your mail server until you delete some here.'
        break
      }
      if (!after || !strangers.length) break
      next = after
    }
  } catch (error) {
    if (error instanceof CourierRefused) throw error
    problem = mailProblem(error, 'incoming')
  } finally {
    sealer.close()
    await api.end(problem).catch(() => undefined)
  }
  return { fetched, busy: false, more: false, problem }
}

const marksOf = ({ isRead, isStarred }: Found): Marks => ({
  isRead,
  isStarred,
  flagColor: isStarred ? 'red' : null,
})

/** Takes over what other mail apps marked, and gives those that aren't here yet. */
async function compare(api: CourierApi, keys: SealingKeys, messages: Found[]) {
  // One without a Message-ID couldn't be told from itself the next time. An app brings it in.
  const byHash = new Map(
    messages
      .filter(({ messageId }) => messageId)
      .map((found) => [deviceHash(keys.hashKey, found.messageId!), found])
  )
  if (!byHash.size) return []
  const changed: (Marks & { id: number })[] = []
  for (const here of await api.inInbox([...byHash.keys()])) {
    const found = byHash.get(here.messageId)
    byHash.delete(here.messageId)
    if (!found || !here.settled) continue
    if (found.isRead === here.isRead && found.isStarred === here.isStarred) continue
    const marks = marksOf(found)
    if (marks.isStarred && here.flagColor) marks.flagColor = here.flagColor
    changed.push({ id: here.id, ...marks })
  }
  if (changed.length) await api.marked(changed)
  return [...byHash.values()]
}

/** Makes a change at the provider. One it can't find a message for stays for an app to make. */
async function make(
  provider: ProviderApi,
  api: CourierApi,
  mailbox: WebsiteMailbox,
  { id, version, message, movedTo, ...marks }: WebsiteChange
) {
  const messageId = await mailbox.messageIdOf(message).catch(() => null)
  const there = messageId && (await provider.find(messageId))
  if (!there) return
  await provider.mark(there, marks)
  const moved = movedTo && (await provider.move(there, movedTo))
  // Its UID in the new folder isn't known: the next app that looks finds it there.
  await api.done(id, version, moved ? { path: movedTo.path, uid: null } : null)
}

/* --------------------------------- Sending -------------------------------- */

/** One attempt at sending a message that waits (outbox.ts), through the provider's own service. */
export async function sendThrough(
  provider: ProviderApi,
  chatter: Chatter,
  keys: SealingKeys,
  message: Waiting,
  draft: Omit<Outgoing, 'date' | 'replyTo'>,
  boundary: () => string
): Promise<Attempt> {
  const date = new Date()
  const raw = writeMessage({ ...draft, replyTo: [], date }, boundary)
  if (raw.length > provider.largest) {
    const problem = 'it’s too large to send from the website. Your phone or computer can.'
    return { state: 'waiting', problem }
  }
  return attempt(chatter, message, async () => {
    return {
      close: () => undefined,
      send: async (last) => {
        last()
        const now = await provider.send(raw)
        const renamed = now && now !== draft.messageId
        return {
          date,
          keepCopy: async () => undefined,
          ...(renamed && { messageId: deviceHash(keys.hashKey, now) }),
        }
      },
    }
  })
}
