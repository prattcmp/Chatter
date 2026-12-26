/** What a device asks the Chatter server about a mailbox it fetches (shared/mail/courier.ts). */
import type {
  CourierFolder,
  CourierStart,
  InboxMessage,
  InboxUpload,
  Cursor,
  KnownMessage,
  Marks,
  SealedUpload,
  Stored,
  WebsiteStart,
} from '../courier.js'
import type { ListedFolder } from './imap.js'

/** Requests to the Chatter server, signed in with the device's key. */
export interface Chatter {
  request(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown
  ): Promise<{ status: number; body: unknown }>
  /** Sends bytes as a file. */
  upload(path: string, bytes: Uint8Array): Promise<{ status: number; body: unknown }>
}

/** The server said no: another device has the mailbox, the keys changed, or the mailbox is gone. */
export class CourierRefused extends Error {
  name = 'CourierRefused'
  status: number
  code: string | null

  constructor(status: number, body: unknown) {
    const { code, error } = (body ?? {}) as { code?: string; error?: string }
    super(error ?? `Chatter answered ${status}`)
    this.status = status
    this.code = code ?? null
  }
}

export class CourierApi {
  private chatter: Chatter
  private base: string

  constructor(chatter: Chatter, accountId: number) {
    this.chatter = chatter
    this.base = `/api/mail/courier/${accountId}`
  }

  begin() {
    return this.ask<CourierStart>('POST', '/begin')
  }

  /* The website, which only knows the provider's own service (website_sync.ts). */

  beginWebsite() {
    return this.ask<WebsiteStart>('POST', '/begin-website')
  }

  async inInbox(messageIds: string[]) {
    const body = { messageIds }
    const reply = await this.ask<{ messages: InboxMessage[] }>('POST', '/inbox/known', body)
    return reply.messages
  }

  marked(changed: (Marks & { id: number })[]) {
    return this.ask('POST', '/inbox/marks', { changed })
  }

  storeFound(message: InboxUpload) {
    return this.ask<Stored>('POST', '/inbox/messages', message)
  }

  end(problem: string | null) {
    return this.ask('POST', '/end', { problem })
  }

  async folders(listed: ListedFolder[]) {
    const folders = listed.map((folder) => ({ ...folder, flags: [...folder.flags].slice(0, 50) }))
    const reply = await this.ask<{ folders: CourierFolder[] }>('PUT', '/folders', { folders })
    return reply.folders
  }

  saveCursor(folder: CourierFolder) {
    const { uidValidity, lastUid, oldestUid, backfilled } = folder
    const cursor: Cursor = { uidValidity, lastUid, oldestUid, backfilled }
    return this.ask('PUT', `/folders/${folder.id}/cursor`, cursor)
  }

  async known(folder: CourierFolder) {
    const reply = await this.ask<{ messages: KnownMessage[] }>('GET', `/folders/${folder.id}/known`)
    return reply.messages
  }

  seen(folder: CourierFolder, changed: (Marks & { id: number })[], gone: number[]) {
    return this.ask('POST', `/folders/${folder.id}/seen`, { changed, gone })
  }

  store(folder: CourierFolder, message: SealedUpload) {
    return this.ask<Stored>('POST', `/folders/${folder.id}/messages`, message)
  }

  async storeFile(id: number, sealed: Uint8Array) {
    const { status, body } = await this.chatter.upload(`${this.base}/files/${id}`, sealed)
    if (status >= 300) throw new CourierRefused(status, body)
  }

  done(id: number, version: number, to: { path: string | null; uid: number | null } | null) {
    return this.ask('POST', `/changes/${id}`, { version, to })
  }

  private async ask<T>(method: 'GET' | 'POST' | 'PUT', path: string, input?: unknown) {
    const { status, body } = await this.chatter.request(method, this.base + path, input)
    if (status >= 300) throw new CourierRefused(status, body)
    return body as T
  }
}
