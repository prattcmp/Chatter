/**
 * Gmail's and Microsoft's own web services, as far as the website uses them
 * (shared/mail/device/provider_api.ts), over one mailbox in memory.
 */
import type { Fetch } from '#shared/mail/device/provider_api'

export type Kept = {
  id: string
  raw: string
  labels: Set<string>
  at: number
}

const idIn = (raw: string) => /^message-id:\s*(\S+)/im.exec(raw)?.[1]
const answer = (status: number, body: unknown) => {
  const bytes = typeof body === 'string' ? Buffer.from(body) : Buffer.from(JSON.stringify(body))
  return {
    status,
    json: async () => JSON.parse(bytes.toString()) as unknown,
    arrayBuffer: async () => new Uint8Array(bytes).buffer as ArrayBuffer,
  }
}

export class ProviderMailbox {
  readonly address = 'ada@example.com'
  token = 'good-token'
  messages: Kept[] = []
  sent: string[] = []
  requests: string[] = []
  /** What to do with the next message that's sent, instead of taking it. */
  sending: (() => { status: number; body: unknown } | 'lost' | 'taken, but lost') | null = null
  /** Gives messages that are sent another Message-ID. */
  renames = false
  labels = new Map<string, string>([['Label_1', 'Bills']])
  private last = 0

  deliver(raw: string, { at = Date.now(), labels = ['INBOX', 'UNREAD'] } = {}) {
    const id = `m${++this.last}`
    this.messages.unshift({ id, raw, labels: new Set(labels), at })
    return id
  }

  byMessageId(messageId: string) {
    return this.messages.find(({ raw }) => idIn(raw) === messageId)
  }

  private take(raw: string) {
    const what = this.sending?.()
    this.sending = null
    if (what === 'lost') throw new TypeError('fetch failed')
    if (what && what !== 'taken, but lost') return answer(what.status, what.body)
    this.sent.push(raw)
    const kept = this.renames ? raw.replace(/^message-id:.*$/im, 'Message-ID: <own@mail>') : raw
    const id = this.deliver(kept, { labels: ['SENT'] })
    if (what === 'taken, but lost') throw new TypeError('fetch failed')
    return { id }
  }

  readonly gmail: Fetch = async (url, { method, headers, body }) => {
    const { pathname, searchParams: query, origin } = new URL(url)
    if (origin !== 'https://gmail.googleapis.com') throw new TypeError(`Not Gmail: ${url}`)
    this.requests.push(`${method} ${pathname}`)
    if (headers.Authorization !== `Bearer ${this.token}`) return answer(401, {})
    if (pathname.startsWith('/upload/')) {
      const taken = this.take(Buffer.from(body as Uint8Array).toString())
      return 'id' in taken ? answer(200, taken) : taken
    }
    const path = pathname.replace('/gmail/v1/users/me', '')
    const input = body ? (JSON.parse(String(body)) as Record<string, any>) : {}
    if (path === '/profile') return answer(200, { emailAddress: 'Ada@example.com' })
    if (path === '/labels') {
      if (method === 'POST') {
        const id = `Label_${this.labels.size + 1}`
        this.labels.set(id, input.name)
        return answer(200, { id })
      }
      return answer(200, { labels: [...this.labels].map(([id, name]) => ({ id, name })) })
    }
    if (path === '/messages') {
      const wanted = query.get('q')?.replace('rfc822msgid:', '')
      const found = wanted
        ? this.messages.filter(({ raw }) => idIn(raw) === `<${wanted}>`)
        : this.messages.filter(({ labels }) => labels.has(query.get('labelIds')!))
      const from = Number(query.get('pageToken') ?? 0)
      const to = from + Number(query.get('maxResults'))
      return answer(200, {
        messages: found.slice(from, to).map(({ id }) => ({ id })),
        ...(found.length > to && { nextPageToken: String(to) }),
      })
    }
    const [, id, action] = /^\/messages\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? []
    const message = this.messages.find((one) => one.id === id)
    if (!message) return answer(404, { error: { message: 'Not found' } })
    if (action === 'trash') {
      message.labels.add('TRASH')
      message.labels.delete('INBOX')
    }
    if (action === 'modify') {
      for (const label of input.addLabelIds) message.labels.add(label)
      for (const label of input.removeLabelIds) message.labels.delete(label)
    }
    return answer(200, {
      id,
      labelIds: [...message.labels],
      internalDate: String(message.at),
      payload: { headers: [{ name: 'Message-Id', value: idIn(message.raw) }] },
      ...(query.get('format') === 'raw' && { raw: Buffer.from(message.raw).toString('base64url') }),
    })
  }

  readonly graph: Fetch = async (url, { method, headers, body }) => {
    const { pathname, searchParams: query, origin } = new URL(url)
    if (origin !== 'https://graph.microsoft.com') throw new TypeError(`Not Graph: ${url}`)
    this.requests.push(`${method} ${pathname}`)
    if (headers.Authorization !== `Bearer ${this.token}`) return answer(401, {})
    const path = decodeURIComponent(pathname.replace('/v1.0/me', ''))
    const json = headers['Content-Type'] === 'application/json'
    const input = body && json ? (JSON.parse(String(body)) as Record<string, any>) : {}
    if (path === '/sendMail') {
      const taken = this.take(Buffer.from(String(body), 'base64').toString())
      return 'id' in taken ? answer(202, '') : taken
    }
    const described = (message: Kept) => ({
      id: message.id,
      internetMessageId: idIn(message.raw),
      isRead: !message.labels.has('UNREAD'),
      flag: { flagStatus: message.labels.has('STARRED') ? 'flagged' : 'notFlagged' },
      receivedDateTime: new Date(message.at).toISOString(),
    })
    if (path === '/mailFolders/inbox/messages') {
      const inbox = this.messages.filter(({ labels }) => labels.has('INBOX'))
      const from = Number(query.get('$skip') ?? 0)
      const to = from + 50
      const next = new URL(url)
      next.searchParams.set('$skip', String(to))
      return answer(200, {
        value: inbox.slice(from, to).map(described),
        ...(inbox.length > to && { '@odata.nextLink': next.toString() }),
      })
    }
    if (path === '/messages') {
      const wanted = /internetMessageId eq '(.*)'/.exec(query.get('$filter') ?? '')?.[1]
      return answer(200, {
        value: this.messages.filter(({ raw }) => idIn(raw) === wanted).map(described),
      })
    }
    if (path === '/mailFolders') {
      if (method === 'POST') return answer(201, { id: `folder:${input.displayName}` })
      return answer(200, { value: [] })
    }
    const [, id, action] = /^\/messages\/([^/]+)(?:\/(\$?\w+))?$/.exec(path) ?? []
    const message = this.messages.find((one) => one.id === id)
    if (!message) return answer(404, { error: { message: 'Not found' } })
    if (action === '$value') return answer(200, message.raw)
    if (action === 'move') {
      message.labels.delete('INBOX')
      message.labels.add(input.destinationId === 'inbox' ? 'INBOX' : input.destinationId)
    }
    if (method === 'PATCH') {
      if (input.isRead) message.labels.delete('UNREAD')
      else message.labels.add('UNREAD')
      if (input.flag.flagStatus === 'flagged') message.labels.add('STARRED')
      else message.labels.delete('STARRED')
    }
    return answer(200, described(message))
  }
}
