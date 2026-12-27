/**
 * Gmail and Microsoft 365 through their own web services, for the website: a
 * browser can't speak IMAP or SMTP. It asks them directly, with a token that
 * only the page has, so the Chatter server sees none of it.
 *
 * Only what the website needs: the Inbox, finding a message, marking and moving
 * it, and sending. The rest is for the apps, over IMAP (sync.ts).
 */
import type { Marks } from '../private/records.js'
import type { Folder } from '../folders.js'
import type { DeviceOAuthProvider } from '../oauth_providers.js'
import { MailServerError, base64, fromBase64, ascii } from './host.js'
import { SignedOutError } from './oauth.js'
import { SendUnknownError } from './smtp.js'

/** The browser's own fetch, as far as it's used here. Tests answer it themselves. */
export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string | Uint8Array<ArrayBuffer> }
) => Promise<{
  status: number
  json(): Promise<unknown>
  arrayBuffer(): Promise<ArrayBuffer>
}>

/** A message in the provider's Inbox. */
export type Found = Pick<Marks, 'isRead' | 'isStarred'> & {
  id: string
  /** With its angle brackets. Few have none. */
  messageId: string | null
  /** When the provider got it (ms since 1970). */
  at: number
}

export type InboxPage = { messages: Found[]; next: string | null }
export type MoveTo = { folder: Folder; name: string | null }

export interface ProviderApi {
  /** Newest first, up to 50 at a time. `next`: from the page before. */
  inbox(next: string | null): Promise<InboxPage>
  /** The whole message, as it was sent. */
  source(id: string): Promise<Uint8Array>
  /** A message by its Message-ID, wherever it is. */
  find(messageId: string): Promise<string | null>
  mark(id: string, marks: Pick<Marks, 'isRead' | 'isStarred'>): Promise<void>
  /** False: it has no such place. */
  move(id: string, to: MoveTo): Promise<boolean>
  /** The largest message it sends this way. */
  readonly largest: number
  /**
   * Hands over a message. Who gets it is in the message, Bcc too. Gives the
   * Message-ID it goes out with, if it's known.
   */
  send(message: Uint8Array): Promise<string | null>
}

/** As read_message.ts reads it, so every device makes the same hash of it. */
const oneId = (value: string | undefined) =>
  value?.match(/<[^<>\s]+>/)?.[0] ?? (value?.trim() || null)

const AT_ONCE = 50
/** Requests at a time, for what has to be asked message by message. */
const SIDE_BY_SIDE = 8

type Json = Record<string, any>

abstract class Service {
  protected abstract readonly base: string

  constructor(
    private readonly provider: DeviceOAuthProvider,
    private readonly token: string,
    private readonly fetcher: Fetch
  ) {}

  protected async reach(
    method: string,
    path: string,
    body?: Json | { type: string; content: string | Uint8Array<ArrayBuffer> }
  ) {
    const url = path.startsWith('https:') ? path : this.base + path
    // Its own answers may name the next address. The token goes nowhere else.
    if (!url.startsWith(new URL(this.base).origin + '/')) throw new MailServerError('protocol')
    const raw = body && 'type' in body && 'content' in body ? body : null
    const reply = await this.fetcher(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(body && { 'Content-Type': raw ? String(raw.type) : 'application/json' }),
      },
      ...(body && { body: raw ? raw.content : JSON.stringify(body) }),
    }).catch(() => {
      throw new MailServerError('closed')
    })
    if (reply.status === 401) throw new SignedOutError(this.provider)
    return reply
  }

  protected async ask<T = Json>(method: string, path: string, body?: Json): Promise<T> {
    const reply = await this.reach(method, path, body)
    if (reply.status >= 300) throw await this.refused(reply)
    return (await reply.json().catch(() => ({}))) as T
  }

  protected async bytes(path: string) {
    const reply = await this.reach('GET', path)
    if (reply.status >= 300) throw await this.refused(reply)
    return new Uint8Array(await reply.arrayBuffer())
  }

  protected async refused(reply: { status: number; json(): Promise<unknown> }) {
    const said = (await reply.json().catch(() => null)) as Json | null
    const why = String(said?.error?.message || `status ${reply.status}`)
    return new MailServerError('said', why, reply.status)
  }

  /**
   * Hands a message over. An answer that never came, or one saying that
   * something broke there, leaves open whether it went.
   */
  protected async handOver(path: string, type: string, content: string | Uint8Array<ArrayBuffer>) {
    let reply
    try {
      reply = await this.reach('POST', path, { type, content })
    } catch (error) {
      if (error instanceof SignedOutError) throw error
      throw new SendUnknownError('closed')
    }
    if (reply.status >= 500) throw new SendUnknownError('protocol')
    // Too many at once: not taken, and nothing wrong with the message.
    if (reply.status === 429) throw new MailServerError('timeout')
    if (reply.status >= 300) throw await this.refused(reply)
    return (await reply.json().catch(() => null)) as Json | null
  }
}

/* ---------------------------------- Gmail --------------------------------- */

type GmailMessage = {
  labelIds?: string[]
  internalDate?: string
  payload?: { headers?: { name: string; value: string }[] }
  raw?: string
}

/** https://developers.google.com/gmail/api/reference/rest */
export class GmailApi extends Service implements ProviderApi {
  protected readonly base = 'https://gmail.googleapis.com/gmail/v1/users/me'
  readonly largest = 25 * 1024 * 1024

  constructor(token: string, fetcher: Fetch) {
    super('google', token, fetcher)
  }

  async address() {
    const { emailAddress } = await this.ask<{ emailAddress?: string }>('GET', '/profile')
    return emailAddress?.toLowerCase() ?? null
  }

  async inbox(next: string | null): Promise<InboxPage> {
    const query = new URLSearchParams({ labelIds: 'INBOX', maxResults: String(AT_ONCE) })
    if (next) query.set('pageToken', next)
    const page = await this.ask<{ messages?: { id: string }[]; nextPageToken?: string }>(
      'GET',
      `/messages?${query}`
    )
    const ids = (page.messages ?? []).map(({ id }) => id)
    const messages: Found[] = []
    for (let from = 0; from < ids.length; from += SIDE_BY_SIDE) {
      const some = ids.slice(from, from + SIDE_BY_SIDE).map((id) => this.about(id))
      const known = await Promise.all(some)
      messages.push(...known.filter((message) => message !== null))
    }
    return { messages, next: page.nextPageToken ?? null }
  }

  /** Null: it was deleted meanwhile. */
  private async about(id: string): Promise<Found | null> {
    const query = 'format=metadata&metadataHeaders=Message-ID'
    const message = await this.ask<GmailMessage>('GET', `${this.at(id)}?${query}`).catch(
      (error) => {
        if (error instanceof MailServerError && error.status === 404) return null
        throw error
      }
    )
    if (!message) return null
    const labels = message.labelIds ?? []
    return {
      id,
      messageId: messageIdOf(message),
      at: Number(message.internalDate) || 0,
      isRead: !labels.includes('UNREAD'),
      isStarred: labels.includes('STARRED'),
    }
  }

  async source(id: string) {
    const { raw } = await this.ask<GmailMessage>('GET', `${this.at(id)}?format=raw`)
    return fromBase64(ascii(raw ?? ''))
  }

  async find(messageId: string) {
    const query = new URLSearchParams({
      q: `rfc822msgid:${messageId.replace(/^<|>$/g, '')}`,
      includeSpamTrash: 'true',
      maxResults: '1',
    })
    const { messages } = await this.ask<{ messages?: { id: string }[] }>(
      'GET',
      `/messages?${query}`
    )
    return messages?.[0]?.id ?? null
  }

  async mark(id: string, { isRead, isStarred }: Pick<Marks, 'isRead' | 'isStarred'>) {
    await this.label(id, isStarred ? ['STARRED'] : [], [
      ...(isRead ? ['UNREAD'] : []),
      ...(isStarred ? [] : ['STARRED']),
    ])
    if (!isRead) await this.label(id, ['UNREAD'], [])
  }

  async move(id: string, { folder, name }: MoveTo) {
    if (folder === 'trash') {
      await this.ask('POST', `${this.at(id)}/trash`)
      return true
    }
    const away = ['TRASH', 'SPAM', 'INBOX']
    if (folder === 'inbox') await this.label(id, ['INBOX'], ['TRASH', 'SPAM'])
    else if (folder === 'archive') await this.label(id, [], away)
    else if (folder === 'junk') await this.label(id, ['SPAM'], ['TRASH', 'INBOX'])
    else if (folder === 'custom' && name) await this.label(id, [await this.labelFor(name)], away)
    else return false
    return true
  }

  private async labelFor(name: string) {
    const { labels } = await this.ask<{ labels?: { id: string; name: string }[] }>('GET', '/labels')
    const same = labels?.find((label) => label.name.toLowerCase() === name.toLowerCase())
    if (same) return same.id
    const { id } = await this.ask<{ id: string }>('POST', '/labels', { name })
    return id
  }

  private label(id: string, addLabelIds: string[], removeLabelIds: string[]) {
    return this.ask('POST', `${this.at(id)}/modify`, { addLabelIds, removeLabelIds })
  }

  async send(message: Uint8Array) {
    const path =
      'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media'
    const sent = await this.handOver(path, 'message/rfc822', new Uint8Array(message))
    if (!sent?.id) return null
    // It went, whatever comes of this.
    const query = 'format=metadata&metadataHeaders=Message-ID'
    const copy = this.ask<GmailMessage>('GET', `${this.at(String(sent.id))}?${query}`)
    return copy.then(messageIdOf).catch(() => null)
  }

  private at(id: string) {
    return `/messages/${encodeURIComponent(id)}`
  }
}

const messageIdOf = ({ payload }: GmailMessage) =>
  oneId(payload?.headers?.find(({ name }) => name.toLowerCase() === 'message-id')?.value)

/* -------------------------------- Microsoft ------------------------------- */

type GraphMessage = {
  id: string
  internetMessageId?: string
  isRead?: boolean
  flag?: { flagStatus?: string }
  receivedDateTime?: string
}

const GRAPH_FOLDERS: Partial<Record<Folder, string>> = {
  inbox: 'inbox',
  archive: 'archive',
  junk: 'junkemail',
  trash: 'deleteditems',
}

/** In an OData filter. */
const quoted = (text: string) => `'${text.replace(/'/g, "''")}'`

/** https://learn.microsoft.com/graph/api/resources/mail-api-overview */
export class GraphApi extends Service implements ProviderApi {
  protected readonly base = 'https://graph.microsoft.com/v1.0/me'
  /** It takes 4 MB at a time, and the message grows by a third in base64. */
  readonly largest = 2.9 * 1024 * 1024

  constructor(token: string, fetcher: Fetch) {
    super('microsoft', token, fetcher)
  }

  async inbox(next: string | null): Promise<InboxPage> {
    const query = new URLSearchParams({
      $top: String(AT_ONCE),
      $orderby: 'receivedDateTime desc',
      $select: 'id,internetMessageId,isRead,flag,receivedDateTime',
    })
    const page = await this.ask<{ 'value'?: GraphMessage[]; '@odata.nextLink'?: string }>(
      'GET',
      next ?? `/mailFolders/inbox/messages?${query}`
    )
    const messages = (page.value ?? []).map((message) => ({
      id: message.id,
      messageId: oneId(message.internetMessageId),
      at: Date.parse(message.receivedDateTime ?? '') || 0,
      isRead: Boolean(message.isRead),
      isStarred: message.flag?.flagStatus === 'flagged',
    }))
    return { messages, next: page['@odata.nextLink'] ?? null }
  }

  source(id: string) {
    return this.bytes(`${this.at(id)}/$value`)
  }

  async find(messageId: string) {
    const query = new URLSearchParams({
      $filter: `internetMessageId eq ${quoted(messageId)}`,
      $select: 'id',
      $top: '1',
    })
    const { value } = await this.ask<{ value?: { id: string }[] }>('GET', `/messages?${query}`)
    return value?.[0]?.id ?? null
  }

  async mark(id: string, { isRead, isStarred }: Pick<Marks, 'isRead' | 'isStarred'>) {
    const flag = { flagStatus: isStarred ? 'flagged' : 'notFlagged' }
    await this.ask('PATCH', this.at(id), { isRead, flag })
  }

  async move(id: string, { folder, name }: MoveTo) {
    const destinationId =
      folder === 'custom' && name ? await this.folderFor(name) : GRAPH_FOLDERS[folder]
    if (!destinationId) return false
    await this.ask('POST', `${this.at(id)}/move`, { destinationId })
    return true
  }

  private async folderFor(displayName: string) {
    const query = new URLSearchParams({
      $filter: `displayName eq ${quoted(displayName)}`,
      $select: 'id',
    })
    const { value } = await this.ask<{ value?: { id: string }[] }>('GET', `/mailFolders?${query}`)
    if (value?.[0]) return value[0].id
    const { id } = await this.ask<{ id: string }>('POST', '/mailFolders', { displayName })
    return id
  }

  async send(message: Uint8Array) {
    // It keeps a copy in Sent Items, and doesn't say which.
    await this.handOver('/sendMail', 'text/plain', base64(message))
    return null
  }

  private at(id: string) {
    return `/messages/${encodeURIComponent(id)}`
  }
}
