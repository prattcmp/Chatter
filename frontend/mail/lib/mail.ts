/**
 * Mail as the app sees it, and the calls that change it (see start/routes.ts).
 *
 * In the desktop app some mailboxes may be kept on the computer, in its mail
 * engine (lib/local_engine.ts): their messages have negative ids, and each
 * call goes where its message lives, or to both and is put together
 * (lib/sources.ts).
 */
import { api, download, request } from '~/mail/lib/http'
import { fetchFile } from '~/lib/download'
import { handbackPort } from '~/lib/desktop'
import { clientKind, connectAndWait, openConnectPage, verifierAndChallenge } from '~/lib/native'
import {
  downloadLocal,
  engineId,
  fetchLocalFile,
  local,
  localRequest,
} from '~/mail/lib/local_engine'
import {
  addCounts,
  addCountsById,
  askEngine,
  both,
  localMail,
  mergedPage,
  split,
  where,
} from '~/mail/lib/sources'
import type { Address } from '@shared/mail/addresses'
import type { RuleAction, RuleCondition } from '@shared/mail/rules'
import type { Folder } from '@shared/mail/folders'
import type { FlagColor } from '@shared/mail/flags'
import type { MailProviders } from '~/mail/lib/app_state'

export type MessageSummary = {
  id: number
  folder: Folder
  /** The mail account it came to (or was sent from), if it's still here. */
  mailAccountId: number | null
  from: Address | null
  to: Address[]
  subject: string
  snippet: string
  isRead: boolean
  /** Flagged. */
  isStarred: boolean
  flagColor: FlagColor | null
  labelIds: number[]
  /** In one of your own folders: which. */
  customFolderId: number | null
  hasAttachments: boolean
  date: string
  /** Scheduled: when it goes out (null once it's sending). */
  sendAt: string | null
  /** Back in Drafts because a scheduled send failed: why. */
  sendError: string | null
  /** Snoozed: when it comes back to the Inbox. */
  snoozedUntil: string | null
  isMuted: boolean
}

export type UnsubscribeOption = {
  method: 'one-click' | 'email' | 'web'
  /** The list's site, the address the email goes to, or the page to open. */
  target: string
}

export type Template = { id: number; name: string; subject: string; body: string }

/** A folder of your own. */
export type CustomFolder = { id: number; name: string; total: number; unread: number }

export type InvitePerson = { name: string; address: string; status?: string }

/** A meeting invite that came with a message. */
export type Invite = {
  method: string
  summary: string
  description: string
  location: string
  start: string | null
  end: string | null
  allDay: boolean
  unknownZone: string | null
  organizer: InvitePerson | null
  attendees: InvitePerson[]
  status: string
  response: 'accepted' | 'tentative' | 'declined' | null
}

export type Vacation = {
  enabled: boolean
  startsAt: string | null
  endsAt: string | null
  subject: string
  body: string
  contactsOnly: boolean
}

export type AttachmentInfo = {
  id: number
  filename: string
  contentType: string
  size: number
  inline: boolean
}

export type FullMessage = MessageSummary & {
  thread?: MessageSummary[]
  filteredBy?: { id: number; name: string } | null
  account?: { id: number; label: string } | null
  cc: Address[]
  bcc: Address[]
  replyTo: Address[]
  textBody: string
  html: string | null
  /** A draft's formatted text, for the editor. */
  editHtml: string | null
  blockedImages: number
  /** Pictures from elsewhere were fetched and shown. */
  imagesShown: boolean
  /** The sender's pictures are always shown. */
  senderTrusted?: boolean
  unsubscribe: UnsubscribeOption | null
  invite: Invite | null
  previousFolder: Folder | null
  inReplyTo: string | null
  attachments: AttachmentInfo[]
}

export type FolderCounts = Record<Folder, { total: number; unread: number }>
/** Each mailbox's own Inbox, by mail account id. */
export type MailboxCounts = Record<number, { total: number; unread: number }>

export type DraftFields = {
  from: number | null
  to: string
  cc: string
  bcc: string
  subject: string
  body: string
  /** Formatted text from the editor (the server makes the plain text from it). */
  html: string
}

export type ListFilter = 'unread' | 'starred' | 'attachments'
export type BulkAction =
  'read' | 'unread' | 'star' | 'unstar' | 'move' | 'delete' | 'snooze' | 'label' | 'unlabel'

export type Label = { id: number; name: string; color: FlagColor; total: number; unread: number }

export type ReplyMode = 'reply' | 'replyAll' | 'forward'

type ListPage = { messages: MessageSummary[]; page: number; hasMore: boolean; total: number }

/**
 * One of your own folders, numbered for where `messageId` lives: the
 * engine's folder of that name for a message kept here, the server's for
 * one there (either made first if that side has none of that name yet).
 */
async function folderFor(messageId: number, folderId: number | undefined) {
  if (folderId === undefined) return undefined
  if (messageId < 0) return customFolders.folderHere(folderId)
  if (folderId > 0) return folderId
  const folders = await customFolders.list()
  const name = folders.find((f) => f.id === folderId)?.name
  if (!name) throw new Error('That folder is gone.')
  const made = await customFolders.create(name)
  return made.id
}

/**
 * A call on one message: asked of the server, or of this computer's engine
 * (with its own id) when that's where it lives.
 */
function on<T>(id: number, method: string, path: (id: number) => string, body?: unknown) {
  return where<T>(
    id,
    () => request<T>(method, path(id), body),
    () => localRequest<T>(method, path(engineId(id)), body).then(withMergedFolders)
  )
}

/** The engine's folder ids on its messages, as the Email tab numbers folders. */
function withMergedFolders<T>(reply: T): T {
  const merged = (localId: number | null) => {
    if (!localId) return localId
    for (const folder of folderNames.values()) if (folder.localId === localId) return folder.id
    return -localId
  }
  const fix = (m: any) =>
    m && 'customFolderId' in m ? { ...m, customFolderId: merged(m.customFolderId) } : m
  const out: any = reply && typeof reply === 'object' ? { ...reply } : reply
  if (out?.message) out.message = fix(out.message)
  if (Array.isArray(out?.messages)) out.messages = out.messages.map(fix)
  return out
}

export const mail = {
  folders: async () => {
    type Counts = { folders: FolderCounts; mailboxes?: MailboxCounts }
    const [server, here] = await both(
      () => api.get<Counts>('/api/mail/folders'),
      () => local.get<Counts>('/api/mail/folders')
    )
    const mailboxes: MailboxCounts = { ...server.mailboxes }
    // Accounts kept on this computer have negative ids here.
    for (const [id, count] of Object.entries(here?.mailboxes ?? {})) mailboxes[-Number(id)] = count
    return { folders: addCounts(server.folders, here?.folders ?? null), mailboxes }
  },

  list: (
    folder: Folder | 'all',
    options: {
      q?: string
      page?: number
      filter?: ListFilter | null
      label?: number | null
      customFolder?: number | null
      /** One mailbox's messages only, wherever it's kept. */
      account?: number | null
      /** With "inbox": every mailbox that notifies, in the unified Inbox or not. */
      notify?: boolean
    } = {}
  ) => {
    // One of your own folders has its own id on each side (or none there).
    const ids = options.customFolder ? customFolders.ids(options.customFolder) : null
    const account = options.account ?? 0
    const elsewhere = {
      server: account < 0 || Boolean(ids && !ids.server),
      local: account > 0 || Boolean(ids && !ids.local),
    }
    const query = (page: number, customFolder: number | null | undefined) => {
      const qs = new URLSearchParams({ folder, page: String(page) })
      if (customFolder) qs.set('customFolder', String(customFolder))
      if (options.label) qs.set('label', String(options.label))
      if (account) qs.set('account', String(Math.abs(account)))
      if (options.notify) qs.set('notify', 'true')
      if (options.q) qs.set('q', options.q)
      if (options.filter) qs.set('filter', options.filter)
      return `/api/mail/messages?${qs}`
    }
    const none = (page: number): ListPage => ({ messages: [], page, hasMore: false, total: 0 })
    return mergedPage<MessageSummary>(
      `${account < 0 ? 'here' : ''}${query(0, options.customFolder)}`,
      options.page ?? 1,
      (page) =>
        elsewhere.server
          ? Promise.resolve(none(page))
          : api.get<ListPage>(query(page, ids?.server)),
      (page) =>
        elsewhere.local
          ? Promise.resolve(none(page))
          : local.get<ListPage>(query(page, ids?.local)).then(withMergedFolders)
    )
  },

  show: (id: number, options: { images?: boolean } = {}) =>
    on<{ message: FullMessage }>(
      id,
      'GET',
      (n) => `/api/mail/messages/${n}${options.images ? '?images=true' : ''}`
    ).then((r) => r.message),

  update: (
    id: number,
    changes: {
      isRead?: boolean
      isStarred?: boolean
      flagColor?: FlagColor | null
      folder?: Folder
      customFolderId?: number
    }
  ) =>
    folderFor(id, changes.customFolderId).then((customFolderId) =>
      on<{ message: MessageSummary }>(id, 'PATCH', (n) => `/api/mail/messages/${n}`, {
        ...changes,
        ...(customFolderId !== undefined && { customFolderId }),
      }).then((r) => r.message)
    ),

  remove: (id: number) => on<{ deleted: boolean }>(id, 'DELETE', (n) => `/api/mail/messages/${n}`),

  restore: (id: number) =>
    on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/restore`, {}).then(
      (r) => r.message
    ),

  emptyTrash: async () => {
    const [server, here] = await both(
      () => api.delete<{ deleted: number }>('/api/mail/trash'),
      () => local.delete<{ deleted: number }>('/api/mail/trash')
    )
    return { deleted: server.deleted + (here?.deleted ?? 0) }
  },

  bulk: async (
    ids: number[],
    action: BulkAction,
    options: {
      folder?: Folder
      until?: string
      flagColor?: FlagColor
      labelId?: number
      customFolderId?: number
    } = {}
  ) => {
    const parts = split(ids)
    const body = async (some: number[]) => ({
      ids: some,
      action,
      ...options,
      ...(options.customFolderId !== undefined && {
        customFolderId: await folderFor(some[0], options.customFolderId),
      }),
    })
    const [server, here] = await Promise.all([
      parts.server.length
        ? api.post<{ changed: number; deleted: number }>(
            '/api/mail/messages/bulk',
            await body(parts.server)
          )
        : { changed: 0, deleted: 0 },
      parts.local.length
        ? local.post<{ changed: number; deleted: number }>(
            '/api/mail/messages/bulk',
            await body(parts.local)
          )
        : { changed: 0, deleted: 0 },
    ])
    return { changed: server.changed + here.changed, deleted: server.deleted + here.deleted }
  },

  setLabels: (id: number, labelIds: number[]) =>
    on<{ message: MessageSummary }>(id, 'PUT', (n) => `/api/mail/messages/${n}/labels`, {
      labelIds,
    }).then((r) => r.message),

  /** Everything in a folder, or in one mailbox's own part of it. */
  markAllRead: async (folder: Folder, account: number | null = null) => {
    const path = `/api/mail/folders/${folder}/read`
    if (account) {
      const its = `${path}?account=${Math.abs(account)}`
      return where(
        account,
        () => api.post<{ changed: number }>(its),
        () => local.post<{ changed: number }>(its)
      )
    }
    const [server, here] = await both(
      () => api.post<{ changed: number }>(path),
      () => local.post<{ changed: number }>(path)
    )
    return { changed: server.changed + (here?.changed ?? 0) }
  },

  snooze: (id: number, until: Date) =>
    on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/snooze`, {
      until: until.toISOString(),
    }).then((r) => r.message),

  unsnooze: (id: number) =>
    on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/unsnooze`, {}).then(
      (r) => r.message
    ),

  mute: (id: number, muted: boolean) =>
    on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/mute`, {
      muted,
    }).then((r) => r.message),

  unsubscribe: (id: number) =>
    on<{ method: UnsubscribeOption['method']; done: boolean; to?: string; url?: string }>(
      id,
      'POST',
      (n) => `/api/mail/messages/${n}/unsubscribe`,
      {}
    ),

  /**
   * Moves it to Junk and makes a rule for its sender. Rules are kept on the
   * Chatter server: for a message kept here, the engine moves it and the
   * same rule is made on the server (first, as the engine put it), whose
   * copy then comes back here.
   */
  block: async (id: number) => {
    type Blocked = { rule: { id: number; name: string } | null; message?: MessageSummary }
    const reply = await on<Blocked>(id, 'POST', (n) => `/api/mail/messages/${n}/block`, {})
    const address = reply.message?.from?.address?.toLowerCase()
    if (id > 0 || !reply.rule || !address) return reply
    const rule = await rules.create({
      name: reply.rule.name,
      enabled: true,
      match: 'any',
      conditions: [
        { field: 'from', op: 'is', value: address },
        { field: 'from', op: 'ends_with', value: `<${address}>` },
      ],
      actions: [{ type: 'move', folder: 'junk' }],
      stopProcessing: true,
    })
    const order = await rules.list()
    await rules.reorder([rule.id, ...order.map((r) => r.id).filter((n) => n !== rule.id)])
    return { ...reply, rule: { id: rule.id, name: rule.name } }
  },

  rsvp: (id: number, response: 'accepted' | 'tentative' | 'declined') =>
    on<{ response: string }>(id, 'POST', (n) => `/api/mail/messages/${n}/rsvp`, { response }),

  cancelSend: (id: number) =>
    on<{ message: FullMessage }>(id, 'POST', (n) => `/api/mail/messages/${n}/cancel-send`, {}).then(
      (r) => r.message
    ),

  contacts: async (q: string) => {
    const path = `/api/mail/contacts?q=${encodeURIComponent(q)}`
    const [server, here] = await both(
      () => api.get<{ contacts: Address[] }>(path),
      () => local.get<{ contacts: Address[] }>(path)
    )
    const seen = new Set(server.contacts.map((c) => c.address.toLowerCase()))
    return [
      ...server.contacts,
      ...(here?.contacts ?? []).filter((c) => !seen.has(c.address.toLowerCase())),
    ]
  },

  /**
   * A new draft, where it'll be sent from: this computer when its From (or
   * the message it answers) is kept here, else the server.
   */
  createDraft: (fields: Partial<DraftFields> & { replyTo?: number; mode?: ReplyMode } = {}) => {
    const noFrom = fields.from === undefined || fields.from === null
    const here = (fields.from ?? 0) < 0 || (noFrom && (fields.replyTo ?? 0) < 0)
    return (
      here
        ? local.post<{ message: FullMessage }>('/api/mail/drafts', fields)
        : api.post<{ message: FullMessage }>('/api/mail/drafts', fields)
    ).then((r) => r.message)
  },

  saveDraft: (id: number, fields: Partial<DraftFields>) =>
    on<{ message: FullMessage }>(id, 'PUT', (n) => `/api/mail/drafts/${n}`, fields).then(
      (r) => r.message
    ),

  /** Now, after `delay` seconds (to undo), or at `sendAt`. */
  send: (id: number, fields: Partial<DraftFields> & { delay?: number; sendAt?: string }) =>
    on<{ message: FullMessage; scheduled?: boolean }>(
      id,
      'POST',
      (n) => `/api/mail/drafts/${n}/send`,
      fields
    ),

  editAsNew: (id: number) =>
    on<{ message: FullMessage }>(id, 'POST', (n) => `/api/mail/messages/${n}/edit-as-new`, {}).then(
      (r) => r.message
    ),

  attach: (draftId: number, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return on<{ attachment: AttachmentInfo }>(
      draftId,
      'POST',
      (n) => `/api/mail/drafts/${n}/attachments`,
      form
    ).then((r) => r.attachment)
  },

  detach: (attachmentId: number) => on(attachmentId, 'DELETE', (n) => `/api/mail/attachments/${n}`),

  sync: async () => {
    type Sync = { fetched: number; error: string | null; configured: boolean }
    const [server, here] = await both(
      () => api.post<Sync>('/api/mail/sync'),
      () => local.post<Sync>('/api/mail/sync')
    )
    if (!here) return server
    return {
      fetched: server.fetched + here.fetched,
      error: [server.error, here.error].filter(Boolean).join('; ') || null,
      configured: server.configured || here.configured,
    }
  },
}

/* ------------------------- Files, from where they are ------------------------ */

/** A message's own file (its .eml, an invite's .ics), from where the message lives. */
export function messageFile(id: number, file: 'eml' | 'invite.ics') {
  return id < 0
    ? fetchLocalFile(`/api/mail/messages/${-id}/${file}`)
    : fetchFile(`/api/mail/messages/${id}/${file}`)
}

export function downloadMessageFile(id: number, file: 'eml' | 'invite.ics', filename: string) {
  return id < 0
    ? downloadLocal(`/api/mail/messages/${-id}/${file}`, filename)
    : download(`/api/mail/messages/${id}/${file}`, filename)
}

export function downloadAttachment(id: number, filename: string) {
  return id < 0
    ? downloadLocal(`/api/mail/attachments/${-id}`, filename)
    : download(`/api/mail/attachments/${id}`, filename)
}

/* ----------------------------- Folders of your own ---------------------------- */

/**
 * Your own folders. Mailboxes kept on this computer have their own (the
 * engine makes them as it finds them on those mailboxes); a folder of the
 * same name in both shows once. Its id is the server's, or negative when
 * it's only here; `localId` is the engine's folder of that name, if any.
 */
export type MergedFolder = CustomFolder & { localId: number | null }

let folderNames = new Map<number, MergedFolder>()

/** The engine's folder for one the Email tab shows (made there if it has none yet). */
async function folderHere(id: number): Promise<number> {
  if (id < 0) return -id
  const folder = folderNames.get(id)
  if (folder?.localId) return folder.localId
  const name =
    folder?.name ?? (await customFolders.list().then((all) => all.find((f) => f.id === id)?.name))
  if (!name) throw new Error('That folder is gone.')
  const made = await localRequest<{ folder: CustomFolder }>('POST', '/api/mail/custom-folders', {
    name,
  }).catch(async () => {
    // Made there meanwhile (by a sync): look it up.
    const there = await localRequest<{ folders: CustomFolder[] }>('GET', '/api/mail/custom-folders')
    const same = there.folders.find((f) => f.name.toLowerCase() === name.toLowerCase())
    if (!same) throw new Error(`Couldn't make the folder ${name} on this computer.`)
    return { folder: same }
  })
  return made.folder.id
}

export const customFolders = {
  list: async (): Promise<MergedFolder[]> => {
    const [server, here] = await both(
      () => api.get<{ folders: CustomFolder[] }>('/api/mail/custom-folders'),
      () => localRequest<{ folders: CustomFolder[] }>('GET', '/api/mail/custom-folders')
    )
    const byName = new Map((here?.folders ?? []).map((f) => [f.name.toLowerCase(), f] as const))
    const merged: MergedFolder[] = server.folders.map((folder) => {
      const there = byName.get(folder.name.toLowerCase())
      byName.delete(folder.name.toLowerCase())
      return there
        ? {
            ...folder,
            total: folder.total + there.total,
            unread: folder.unread + there.unread,
            localId: there.id,
          }
        : { ...folder, localId: null }
    })
    for (const there of byName.values()) merged.push({ ...there, id: -there.id, localId: there.id })
    merged.sort((a, b) => a.name.localeCompare(b.name))
    folderNames = new Map(merged.map((f) => [f.id, f]))
    return merged
  },
  create: (name: string) =>
    api.post<{ folder: CustomFolder }>('/api/mail/custom-folders', { name }).then((r) => r.folder),
  rename: async (id: number, name: string) => {
    const folder = folderNames.get(id)
    const [server] = await Promise.all([
      id > 0 ? api.put<{ folder: CustomFolder }>(`/api/mail/custom-folders/${id}`, { name }) : null,
      folder?.localId
        ? localRequest('PUT', `/api/mail/custom-folders/${folder.localId}`, { name })
        : null,
    ])
    return server?.folder ?? { ...folder!, name }
  },
  remove: async (id: number) => {
    const folder = folderNames.get(id)
    const [server, here] = await Promise.all([
      id > 0 ? api.delete<{ moved: number }>(`/api/mail/custom-folders/${id}`) : { moved: 0 },
      folder?.localId
        ? localRequest<{ moved: number }>('DELETE', `/api/mail/custom-folders/${folder.localId}`)
        : { moved: 0 },
    ])
    return { moved: server.moved + here.moved }
  },
  /** The ids to ask each side with, for a folder's list. */
  ids: (id: number) => ({
    server: id > 0 ? id : null,
    local: id < 0 ? -id : (folderNames.get(id)?.localId ?? null),
  }),
  folderHere,
}

/* --------------------------------- Vacation -------------------------------- */

/* --------------------- Settings, copied to this computer -------------------- */

let mirrorTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Labels, rules, templates, trusted senders and the vacation reply are kept
 * on the Chatter server; mailboxes kept on this computer follow copies of
 * them (MailMirrorController on the server). Sent whole, shortly after any
 * of them changes, and when the Email tab first finds mail here.
 */
export async function mirrorSettings() {
  if (!(await askEngine())) return
  const [labelList, folderList, ruleList, templateList, senders, vacationNow] = await Promise.all([
    api.get<{ labels: Label[] }>('/api/mail/labels'),
    api.get<{ folders: CustomFolder[] }>('/api/mail/custom-folders'),
    api.get<{ rules: Rule[] }>('/api/mail/rules'),
    api.get<{ templates: Template[] }>('/api/mail/templates'),
    api.get<{ senders: string[] }>('/api/mail/trusted-senders'),
    api.get<{ vacation: Vacation }>('/api/mail/vacation'),
  ])
  await localRequest('PUT', '/api/mail/mirror', {
    labels: labelList.labels.map(({ id, name, color }) => ({ id, name, color })),
    folders: folderList.folders.map(({ id, name }) => ({ id, name })),
    rules: ruleList.rules,
    templates: templateList.templates,
    trustedSenders: senders.senders,
    vacation: vacationNow.vacation,
  })
}

function scheduleMirror() {
  if (!localMail.inUse) return
  if (mirrorTimer) clearTimeout(mirrorTimer)
  mirrorTimer = setTimeout(() => {
    mirrorTimer = null
    mirrorSettings().catch((error) => {
      localMail.problem = `Settings didn't reach this computer's mailboxes: ${(error as Error).message}`
    })
  }, 300)
}

/** A change to a setting kept on the server, then copied here. */
const mirrored = <T>(change: Promise<T>) =>
  change.then((result) => {
    scheduleMirror()
    return result
  })

/* --------------------------------- Vacation -------------------------------- */

export const vacation = {
  show: () => api.get<{ vacation: Vacation }>('/api/mail/vacation').then((r) => r.vacation),
  save: (form: Vacation) =>
    mirrored(api.put<{ vacation: Vacation }>('/api/mail/vacation', form)).then((r) => r.vacation),
}

/* --------------------------------- Labels --------------------------------- */

export const labels = {
  /** With their counts from both (labels have the same ids here, see mirrorSettings). */
  list: async () => {
    const [server, here] = await both(
      () => api.get<{ labels: Label[] }>('/api/mail/labels'),
      () => local.get<{ labels: Label[] }>('/api/mail/labels')
    )
    return addCountsById(server.labels, here?.labels ?? null)
  },
  create: (form: { name: string; color: FlagColor }) =>
    mirrored(api.post<{ label: Label }>('/api/mail/labels', form)).then((r) => r.label),
  update: (id: number, form: { name: string; color: FlagColor }) =>
    mirrored(api.put<{ label: Label }>(`/api/mail/labels/${id}`, form)).then((r) => r.label),
  remove: (id: number) => mirrored(api.delete(`/api/mail/labels/${id}`)),
}

/* -------------------------------- Templates ------------------------------- */

export const templates = {
  list: () => api.get<{ templates: Template[] }>('/api/mail/templates').then((r) => r.templates),
  create: (form: Omit<Template, 'id'>) =>
    mirrored(api.post<{ template: Template }>('/api/mail/templates', form)).then((r) => r.template),
  update: (id: number, form: Omit<Template, 'id'>) =>
    mirrored(api.put<{ template: Template }>(`/api/mail/templates/${id}`, form)).then(
      (r) => r.template
    ),
  remove: (id: number) => mirrored(api.delete(`/api/mail/templates/${id}`)),
}

/* ----------------------------- Trusted senders ----------------------------- */

export const trustedSenders = {
  list: () => api.get<{ senders: string[] }>('/api/mail/trusted-senders').then((r) => r.senders),
  add: (address: string) => mirrored(api.post('/api/mail/trusted-senders', { address })),
  remove: (address: string) =>
    mirrored(api.delete(`/api/mail/trusted-senders?address=${encodeURIComponent(address)}`)),
}

/* -------------------------------- Accounts -------------------------------- */

export type MailAccountForm = {
  emailAddress: string
  displayName: string | null
  signature: string | null
  isDefault: boolean
  /** Its Inbox is part of the unified one. */
  inUnifiedInbox: boolean
  /** New mail in it shows a notification, on devices that have those on. */
  notify: boolean
  imapHost: string | null
  imapPort: number | null
  imapSecure: boolean
  imapUsername: string | null
  imapPassword?: string | null
  smtpHost: string | null
  smtpPort: number | null
  smtpSecure: boolean
  smtpUsername: string | null
  smtpPassword?: string | null
  /** How many messages Chatter keeps for it, across its folders; null: all (within the cap). */
  keepCount?: number | null
}

/** How an account signs in: its own servers and password, OAuth, Yahoo's app password, or the Proton bridge. */
export type MailProvider = 'imap' | 'google' | 'microsoft' | 'yahoo' | 'proton'

/** The ones that sign in on their own page. Yahoo only where the server's app may (MailProviders). */
export type OAuthProvider = 'google' | 'microsoft' | 'yahoo'
export const isOAuthProvider = (value: unknown): value is OAuthProvider =>
  value === 'google' || value === 'microsoft' || value === 'yahoo'

export const PROVIDER_LABELS: Record<MailProvider, string> = {
  imap: 'IMAP',
  google: 'Gmail',
  microsoft: 'Microsoft 365',
  yahoo: 'Yahoo Mail',
  proton: 'Proton Mail',
}

export type MailAccount = MailAccountForm & {
  id: number
  provider: MailProvider
  label: string
  hasImapPassword: boolean
  hasSmtpPassword: boolean
  canFetch: boolean
  canSend: boolean
  lastSyncedAt: string | null
  lastSyncError: string | null
  protonAddresses: string[] | null
  /** Kept on this computer (the desktop app's mail engine), never on the server. */
  local?: boolean
  keepCount: number | null
  /** Messages kept now, and the oldest one's date (null when not counted). */
  kept: number | null
  oldestKept: string | null
  /** Older mail is still coming in, newest first. */
  backfilling: boolean
}

/** Where a new account goes: the Chatter server, or this computer. */
export type AccountHome = 'server' | 'local'

/** Where the Proton sign-in is: what Proton wants next, or done with the new account. */
export type ProtonStep = {
  loginId: string | null
  step: 'human-verification' | 'totp' | 'mailbox-password' | 'done'
  /** At 'human-verification': Proton's page for its check, to open in a browser. */
  verifyUrl: string | null
  account: MailAccount | null
}

/** What a Proton sign-in step sends on: the check done, a 2FA code, or the mailbox password. */
export type ProtonContinue = { humanVerified?: boolean; totp?: string; mailboxPassword?: string }

export type MailAppSettings = {
  imap: { host: string; port: number; security: string }
  smtp: { host: string; port: number; security: string }
  username: string
  password: string
}

/** The server's calls, or this computer's engine's. */
const at = (home: AccountHome) => (home === 'local' ? local : api)

export const accounts = {
  /** Both places' (this computer's have negative ids and `local`). */
  list: async () => {
    const [server, here] = await both(
      () => api.get<{ accounts: MailAccount[] }>('/api/mail/accounts'),
      () => local.get<{ accounts: MailAccount[] }>('/api/mail/accounts')
    )
    return [...server.accounts, ...(here?.accounts ?? [])]
  },
  create: (form: MailAccountForm, home: AccountHome = 'server') =>
    at(home)
      .post<{ account: MailAccount }>('/api/mail/accounts', form)
      .then((r) => r.account),
  update: (id: number, form: MailAccountForm) =>
    on<{ account: MailAccount }>(id, 'PUT', (n) => `/api/mail/accounts/${n}`, form).then(
      (r) => r.account
    ),
  remove: (id: number) => on(id, 'DELETE', (n) => `/api/mail/accounts/${n}`),
  sync: (id: number) =>
    on<{ fetched: number }>(id, 'POST', (n) => `/api/mail/accounts/${n}/sync`, {}),

  /** Gmail, Microsoft 365 and Yahoo: the address to open in a browser to connect. */
  oauthStart: (
    provider: OAuthProvider,
    client: 'web' | 'ios' | 'desktop',
    home: AccountHome = 'server',
    challenge: string | null = null,
    handback: number | null = null
  ) =>
    at(home)
      .post<{ url: string }>(`/api/mail/oauth/${provider}/start`, {
        client,
        ...(challenge && { challenge }),
        ...(handback && { handback }),
      })
      .then((r) => r.url),

  /**
   * Connects (or signs in again to) Gmail, Microsoft 365 or Yahoo, straight to the
   * provider's sign-in:
   * - the website goes there in this tab and comes back to Settings;
   * - the iOS and desktop apps open it in the sign-in sheet or the browser,
   *   which hands the result back to this app; it's claimed with a verifier
   *   only this app has (MailOAuthService.park on the server), so a link
   *   someone else sent can't connect your mailbox to their account;
   * - on this computer (the desktop app's engine, one account, nobody
   *   else's to attach to) the browser finishes it there.
   * The account, null if the sheet was closed or nothing came back, or
   * 'opened' when it finishes elsewhere.
   */
  connect: async (
    provider: OAuthProvider,
    home: AccountHome = 'server'
  ): Promise<MailAccount | 'opened' | null> => {
    const client = clientKind()
    if (home === 'server' && client !== 'web') {
      const { verifier, challenge } = await verifierAndChallenge()
      // The desktop app takes the token back on 127.0.0.1 (desktop/src/handback.ts).
      const handback = client === 'desktop' ? await handbackPort() : null
      const url = await accounts.oauthStart(provider, client, home, challenge, handback)
      const token = await connectAndWait(url)
      if (!token) return null
      const claimed = await api.post<{ account: MailAccount }>('/api/mail/oauth/claim', {
        token,
        verifier,
      })
      return claimed.account
    }
    await openConnectPage(await accounts.oauthStart(provider, client, home))
    return 'opened'
  },

  /** Yahoo Mail with an app password made there: checked at Yahoo, then added (or updated). */
  yahooSignIn: (emailAddress: string, password: string, home: AccountHome = 'server') =>
    at(home)
      .post<{ account: MailAccount }>('/api/mail/yahoo/sign-in', { emailAddress, password })
      .then((r) => r.account),

  /** Proton Mail, signed in a step at a time through the server's bridge or this computer's. */
  protonLogin: (username: string, password: string, home: AccountHome = 'server') =>
    at(home).post<ProtonStep>('/api/mail/proton/login', { username, password }),
  protonContinue: (loginId: string, input: ProtonContinue, home: AccountHome = 'server') =>
    at(home).post<ProtonStep>(`/api/mail/proton/login/${encodeURIComponent(loginId)}`, input),
  protonCancel: (loginId: string, home: AccountHome = 'server') =>
    at(home).delete(`/api/mail/proton/login/${encodeURIComponent(loginId)}`),
  /** How to use a Proton account's bridge from another mail app (when it's offered). */
  mailApps: (id: number) =>
    on<MailAppSettings>(id, 'GET', (n) => `/api/mail/accounts/${n}/mail-apps`),
  /** What this computer's engine can add (its providers), or null when it can't run. */
  localProviders: () =>
    local
      .get<{ mail: { providers?: MailProviders } }>('/api/mail/state')
      .then((r) => r.mail?.providers ?? null),
}

/* ---------------------------------- Rules --------------------------------- */

export type RuleForm = {
  name: string
  enabled: boolean
  match: 'all' | 'any'
  conditions: RuleCondition[]
  actions: RuleAction[]
  stopProcessing: boolean
}
export type Rule = RuleForm & { id: number; position: number }

type Preview = { checked: number; error: string | null; matches: MessageSummary[] }

/** A rule's conditions as this computer's engine numbers accounts (as MailMirrorController does). */
const conditionsHere = (form: RuleForm): RuleForm => ({
  ...form,
  conditions: form.conditions.map((c) =>
    c.field === 'account' && c.value !== null ? { ...c, value: c.value < 0 ? -c.value : 0 } : c
  ),
})

export const rules = {
  list: () => api.get<{ rules: Rule[] }>('/api/mail/rules').then((r) => r.rules),
  create: (form: RuleForm) =>
    mirrored(api.post<{ rule: Rule }>('/api/mail/rules', form)).then((r) => r.rule),
  update: (id: number, form: RuleForm) =>
    mirrored(api.put<{ rule: Rule }>(`/api/mail/rules/${id}`, form)).then((r) => r.rule),
  remove: (id: number) => mirrored(api.delete(`/api/mail/rules/${id}`)),
  reorder: (ids: number[]) =>
    mirrored(api.post<{ rules: Rule[] }>('/api/mail/rules/reorder', { ids })).then((r) => r.rules),
  /** What it would match, here and on the server. */
  preview: async (form: RuleForm) => {
    const [server, here] = await both(
      () => api.post<Preview>('/api/mail/rules/preview', form),
      () => local.post<Preview>('/api/mail/rules/preview', conditionsHere(form))
    )
    if (!here) return server
    return {
      checked: server.checked + here.checked,
      error: server.error ?? here.error,
      matches: [...server.matches, ...here.matches].sort((a, b) => b.date.localeCompare(a.date)),
    }
  },
  /** Runs on the server's mail and this computer's (its copy has the same id). */
  run: async (id: number) => {
    if (mirrorTimer) await mirrorSettings()
    type Run = { checked: number; changed: number }
    const [server, here] = await both(
      () => api.post<Run>(`/api/mail/rules/${id}/run`),
      () => local.post<Run>(`/api/mail/rules/${id}/run`)
    )
    return {
      checked: server.checked + (here?.checked ?? 0),
      changed: server.changed + (here?.changed ?? 0),
    }
  },
}

/* -------------------------------- Local AI -------------------------------- */

export type AiModel = {
  key: string
  name: string
  size: string
  memory: string
  note: string
  source: string
  downloaded: boolean
  bytes: number | null
  download: { received: number; total: number | null; error: string | null } | null
  error: string | null
}

export const ai = {
  models: () =>
    api.get<{ enabled: boolean; downloadsAllowed: boolean; runtime: boolean; models: AiModel[] }>(
      '/api/mail/ai/models'
    ),
  download: (key: string) => api.post(`/api/mail/ai/models/${key}/download`),
  remove: (key: string) => api.delete(`/api/mail/ai/models/${key}`),
  try: (key: string, question: string, messageId: number) =>
    api.post<{ answer: boolean; ms: number }>(`/api/mail/ai/models/${key}/try`, {
      question,
      messageId,
    }),
}
