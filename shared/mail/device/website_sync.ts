/**
 * The website's turn at a Gmail or Microsoft 365 mailbox, for as long as it's
 * open and signed in there: new mail from the Inbox, and what was changed in
 * Chatter, changed there too.
 *
 * It does less than the apps (sync.ts): only the Inbox's newest messages, no
 * older mail and no other folders. What it brings in has no UID. An app that
 * looks later finds the same message by its Message-ID, and adds one.
 */
import { Courier } from '../private/courier.js'
import { type Attempt, attempt, outgoingOf } from '../private/outbox.js'
import type { Marks } from '../private/records.js'
import { MAX_SOURCE } from '../private/take_in.js'
import type { MailVault } from '../vault/vault.js'
import { type Host, MailServerError } from './host.js'
import type { Found, ProviderApi } from './provider_api.js'
import { readMessage } from './read_message.js'
import { type SyncOutcome, syncProblem } from './sync.js'
import { writeMessage } from './write_message.js'

/** Pages of 50, at most, in one turn. */
const PAGES = 4

/** What IMAP calls every Inbox. An app that fetches the mailbox finds the messages there. */
const INBOX = { path: 'INBOX', folder: 'inbox', customFolderId: null, uidValidity: null } as const

/** `mailbox`: its name in the vault. */
export async function syncInbox(
  provider: ProviderApi,
  vault: MailVault,
  mailbox: string,
  decoder: Pick<Host, 'decode'>
): Promise<SyncOutcome> {
  const courier = new Courier(vault, mailbox)
  const since = Date.parse(courier.mailbox.createdAt)
  let left = courier.room
  let fetched = 0

  const bringIn = async (found: Found) => {
    const history = found.at < since
    if (history && left-- <= 0) return
    const source = await provider.source(found.id)
    // The provider's word for its Message-ID, the same as it's looked up by.
    const message = { ...readMessage(source, decoder), messageId: found.messageId }
    const marks = marksOf(found)
    const large = source.length > MAX_SOURCE
    const info = { uid: null, size: source.length, marks, history, large }
    if (await courier.add(INBOX, message, info)) fetched++
    await courier.settle()
  }

  let problem: string | null = null
  try {
    // First, so what's there isn't taken for newer than what was done here.
    await makeChanges(provider, courier)
    let next: string | null = null
    for (let page = 0; page < PAGES; page++) {
      const { messages, next: after } = await provider.inbox(next)
      const strangers = compare(courier, messages)
      // Oldest first, so the newest shows on top.
      for (const found of strangers.sort((a, b) => a.at - b.at)) await bringIn(found)
      if (!after || !strangers.length) break
      next = after
    }
    courier.trim()
    await courier.commit()
  } catch (error) {
    problem = syncProblem(error)
  }
  return { fetched, more: false, problem }
}

const marksOf = ({ isRead, isStarred }: Found): Marks => ({
  isRead,
  isStarred,
  flagColor: isStarred ? 'red' : null,
})

/** Takes over what other mail apps marked, and gives those that aren't here yet. */
function compare(courier: Courier, messages: Found[]) {
  // One without a Message-ID couldn't be told from itself the next time. An app brings it in.
  const strangers = new Map(
    messages.filter(({ messageId }) => messageId).map((found) => [found.messageId!, found])
  )
  const changed: (Marks & { name: string })[] = []
  for (const [messageId, here] of courier.inInbox([...strangers.keys()])) {
    const found = strangers.get(messageId)!
    strangers.delete(messageId)
    if (!here.settled) continue
    if (found.isRead === here.isRead && found.isStarred === here.isStarred) continue
    const marks = marksOf(found)
    if (marks.isStarred && here.flagColor) marks.flagColor = here.flagColor
    changed.push({ name: here.name, ...marks })
  }
  courier.marked(changed)
  return [...strangers.values()]
}

/** Makes changes at the provider. One it can't find a message for stays for an app to make. */
async function makeChanges(provider: ProviderApi, courier: Courier) {
  for (const { messageId, movedTo, ...change } of courier.serviceChanges()) {
    const there = await provider.find(messageId)
    if (!there) continue
    await provider.mark(there, change)
    const moved = movedTo && (await provider.move(there, movedTo))
    // Where that is over IMAP isn't known: the next app that looks finds it there.
    await courier.done({ kind: 'update', ...change }, moved ? { path: '', uid: null } : null)
  }
}

/* --------------------------------- Sending -------------------------------- */

/** One attempt at sending a message that waits (outbox.ts), through the provider's own service. */
export function sendThrough(
  provider: ProviderApi,
  vault: MailVault,
  name: string,
  boundary: () => string
): Promise<Attempt> {
  return attempt(vault, name, async () => ({
    close: () => undefined,
    send: async (message, last) => {
      const draft = await outgoingOf(vault, message)
      const date = new Date()
      const raw = writeMessage({ ...draft, date }, boundary)
      if (raw.length > provider.largest) {
        const why = 'It’s too large to send from the website. Your phone or computer can.'
        throw new MailServerError('said', why)
      }
      last()
      const now = await provider.send(raw)
      const renamed = now && now !== draft.messageId
      return { date, keepCopy: async () => undefined, ...(renamed && { messageId: now }) }
    },
  }))
}
