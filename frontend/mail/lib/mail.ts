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
import { saveFile } from '~/lib/images'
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
import {
  forgetTrustedSenders,
  openReply,
  openWithText,
  openedFile,
  rememberFile,
  withItemKeys,
  type Pictures,
} from '~/mail/lib/sealed'
import {
  connectHere,
  disconnectHere,
  signedInHere,
  syncAllHere,
  letGoHere,
  syncHere,
} from '~/mail/lib/device_mail'
import { deviceMailboxes, mailLock } from '~/mail/lib/encryption_state'
import { matchesHere, tryHere, type AiInfo } from '~/mail/lib/ai_here'
import { searchHere, suggestPeople } from '~/mail/lib/local_search'
import type { Seal } from '@shared/e2ee/mail'
import type { Address } from '@shared/mail/addresses'
import type { RuleAction, RuleCondition } from '@shared/mail/rules'
import type { Folder } from '@shared/mail/folders'
import type { FlagColor } from '@shared/mail/flags'
import { inviteFile } from '@shared/mail/files'
import type { MailboxAccess } from '@shared/mail/device/jobs'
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
  /** Scheduled, for one of its owner's devices to send: how far that is. */
  sending?: 'waiting' | 'sending' | 'unsure'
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
 * (with its own id) when that's where it lives. A message the server keeps
 * encrypted is opened here (lib/sealed.ts).
 */
function on<T>(
  id: number,
  method: string,
  path: (id: number) => string,
  body?: unknown,
  pictures?: Pictures
) {
  return where<T>(
    id,
    () => request<T>(method, path(id), body).then((reply) => openReply(reply, { pictures })),
    () => localRequest<T>(method, path(engineId(id)), body).then(withMergedFolders)
  )
}

/**
 * The same for what the server can only do by reading the message: its keys
 * go along, if it's kept encrypted (and `files`: its files' keys too).
 */
const onOpened = <T>(
  id: number,
  method: string,
  path: (id: number) => string,
  body: object,
  options: { files: boolean } = { files: false }
) => withItemKeys(id, options, (keys) => on<T>(id, method, path, keys ? { ...body, keys } : body))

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

/** Whether a message is in a mailbox whose mail the server never opens. */
const onlyOnDevices = (account: number | null | undefined) =>
  Boolean(account) && deviceMailboxes.value.has(account!)

/** Writing mail that's sealed before it's saved: only for people with such a mailbox. */
const deviceDrafts = () => import('~/mail/lib/device_drafts')
const sealsDrafts = () => deviceMailboxes.value.size > 0 && mailLock.value === 'ready'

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
          : options.q && mailLock.value !== 'off'
            ? // The server can't search what it can't read: the copy on this device is.
              searchHere(folder, options.q, page, {
                filter: options.filter,
                label: options.label,
                customFolder: ids?.server,
                account,
              })
            : api.get<ListPage>(query(page, ids?.server)).then((reply) => openReply(reply)),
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
      (n) => `/api/mail/messages/${n}${options.images ? '?images=true' : ''}`,
      undefined,
      options.images ? 'always' : 'trusted'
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

  unsubscribe: async (
    id: number,
    account?: number | null
  ): Promise<{ method: UnsubscribeOption['method']; done: boolean; to?: string }> => {
    if (onlyOnDevices(account)) {
      const { leaveList } = await import('~/mail/lib/device_messages')
      return leaveList(id)
    }
    return onOpened(id, 'POST', (n) => `/api/mail/messages/${n}/unsubscribe`, {})
  },

  /**
   * Moves it to Junk and makes a rule for its sender. Rules are kept on the
   * Chatter server: for a message kept here, the engine moves it and the
   * same rule is made on the server (first, as the engine put it), whose
   * copy then comes back here.
   */
  block: async (id: number, sender?: string) => {
    type Blocked = { rule: { id: number; name: string } | null; message?: MessageSummary }
    const reply = await on<Blocked>(id, 'POST', (n) => `/api/mail/messages/${n}/block`, {
      // The rule needs to know whom to look out for, which the server can't read here.
      ...(mailLock.value !== 'off' && sender && { address: sender }),
    })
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

  rsvp: async (
    id: number,
    response: 'accepted' | 'tentative' | 'declined',
    account?: number | null
  ) => {
    if (onlyOnDevices(account)) {
      const { answerInvite } = await import('~/mail/lib/device_messages')
      return answerInvite(id, response)
    }
    return onOpened<{ response: string }>(
      id,
      'POST',
      (n) => `/api/mail/messages/${n}/rsvp`,
      { response },
      { files: true }
    )
  },

  cancelSend: async (id: number) => {
    const path = (n: number) => `/api/mail/messages/${n}/cancel-send`
    const { message } = await on<{ message: FullMessage }>(id, 'POST', path, {})
    await letGoHere(id)
    return message
  },

  contacts: async (q: string) => {
    const path = `/api/mail/contacts?q=${encodeURIComponent(q)}`
    const [server, here] = await both(
      // From mail the server can't read, the suggestions are made here.
      () =>
        mailLock.value === 'off'
          ? api.get<{ contacts: Address[] }>(path)
          : suggestPeople(q).then((contacts) => ({ contacts })),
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
  createDraft: async (
    fields: Partial<DraftFields> & { replyTo?: number; mode?: ReplyMode } = {}
  ): Promise<FullMessage> => {
    const noFrom = fields.from === undefined || fields.from === null
    const here = (fields.from ?? 0) < 0 || (noFrom && (fields.replyTo ?? 0) < 0)
    if (here) {
      return local.post<{ message: FullMessage }>('/api/mail/drafts', fields).then((r) => r.message)
    }
    if (sealsDrafts()) {
      const { createSealedDraft } = await deviceDrafts()
      return createSealedDraft(fields)
    }
    const create = (keys?: object) =>
      api
        .post<{ message: FullMessage }>('/api/mail/drafts', { ...fields, ...(keys && { keys }) })
        .then((reply) => openReply(reply))
        .then((r) => r.message)
    // Quoting (or forwarding) a message kept encrypted: the server gets its keys for that.
    return fields.replyTo
      ? withItemKeys(fields.replyTo, { files: fields.mode === 'forward' }, create)
      : create()
  },

  saveDraft: async (id: number, fields: Partial<DraftFields>) => {
    if (id > 0 && sealsDrafts()) {
      const { saveSealedDraft } = await deviceDrafts()
      return saveSealedDraft(id, fields)
    }
    const { message } = await onOpened<{ message: FullMessage }>(
      id,
      'PUT',
      (n) => `/api/mail/drafts/${n}`,
      fields
    )
    return message
  },

  /** Now, after `delay` seconds (to undo), or at `sendAt`. */
  send: async (
    id: number,
    fields: Partial<DraftFields> & { delay?: number; sendAt?: string }
  ): Promise<unknown> => {
    const { delay, sendAt, ...draft } = fields
    // One of this person's devices sends it, not the server.
    if (id > 0 && onlyOnDevices(fields.from)) {
      const { sendDraft } = await deviceDrafts()
      return sendDraft(id, draft, { delay, sendAt })
    }
    return onOpened<{ message: FullMessage; scheduled?: boolean }>(
      id,
      'POST',
      (n) => `/api/mail/drafts/${n}/send`,
      fields,
      { files: true }
    )
  },

  /** Nobody could tell whether it went, and its owner has looked. */
  settleSent: async (id: number, went: boolean) => {
    await api.post(`/api/mail/outbox/${id}/${went ? 'went' : 'again'}`, {})
  },

  editAsNew: async (id: number) => {
    if (id > 0 && sealsDrafts()) {
      const { editSealedAsNew } = await deviceDrafts()
      return editSealedAsNew(id)
    }
    const { message } = await onOpened<{ message: FullMessage }>(
      id,
      'POST',
      (n) => `/api/mail/messages/${n}/edit-as-new`,
      {},
      { files: true }
    )
    return message
  },

  attach: async (draftId: number, file: File): Promise<AttachmentInfo> => {
    if (draftId > 0 && sealsDrafts()) {
      const { attachSealed } = await deviceDrafts()
      const contentType = file.type || 'application/octet-stream'
      const { attachment, file: stored } = await attachSealed(
        draftId,
        { filename: file.name.slice(0, 255), contentType, contentId: null },
        new Uint8Array(await file.arrayBuffer())
      )
      rememberFile(draftId, attachment, stored.sealed)
      return attachment
    }
    const form = new FormData()
    form.append('file', file)
    return on<{ attachment: AttachmentInfo & { sealed?: Seal | null } }>(
      draftId,
      'POST',
      (n) => `/api/mail/drafts/${n}/attachments`,
      form
    ).then(({ attachment }) => {
      rememberFile(draftId, attachment, attachment.sealed)
      return attachment
    })
  },

  detach: (attachmentId: number) => on(attachmentId, 'DELETE', (n) => `/api/mail/attachments/${n}`),

  sync: async () => {
    type Sync = { fetched: number; error: string | null; configured: boolean }
    const [[server, here], own] = await Promise.all([
      both(
        () => api.post<Sync>('/api/mail/sync'),
        () => local.post<Sync>('/api/mail/sync')
      ),
      syncAllHere(),
    ])
    return {
      fetched: server.fetched + (here?.fetched ?? 0) + own.fetched,
      error: [server.error, here?.error, own.error].filter(Boolean).join('; ') || null,
      configured: server.configured || Boolean(here?.configured),
    }
  },
}

/* ------------------------- Files, from where they are ------------------------ */

/**
 * A message's own file (its .eml, an invite's .ics), from where the message
 * lives. For one kept encrypted, the server makes the .eml with its keys, and
 * the invite (`attachments`) is opened here.
 */
export async function messageFile(
  id: number,
  file: 'eml' | 'invite.ics',
  attachments: AttachmentInfo[] = [],
  account: number | null = null
): Promise<Blob> {
  if (id < 0) return fetchLocalFile(`/api/mail/messages/${-id}/${file}`)
  if (file === 'eml' && onlyOnDevices(account)) {
    const { emlFile } = await import('~/mail/lib/device_messages')
    return emlFile(id)
  }
  if (mailLock.value !== 'off') {
    const invite = file === 'invite.ics' ? inviteFile(attachments) : null
    if (invite) {
      const opened = await openedFile(invite.id)
      if (opened) return opened
    } else {
      return withItemKeys(id, { files: true }, (keys) =>
        fetchFile(`/api/mail/messages/${id}/${file}`, keys && { keys })
      )
    }
  }
  return fetchFile(`/api/mail/messages/${id}/${file}`)
}

const save = (blob: Blob, filename: string) =>
  saveFile(new File([blob], filename, { type: blob.type || 'application/octet-stream' }))

export async function downloadMessageFile(
  id: number,
  file: 'eml' | 'invite.ics',
  filename: string,
  account: number | null = null
) {
  if (id < 0) return downloadLocal(`/api/mail/messages/${-id}/${file}`, filename)
  await save(await messageFile(id, file, [], account), filename)
}

export async function downloadAttachment(id: number, filename: string) {
  if (id < 0) return downloadLocal(`/api/mail/attachments/${-id}`, filename)
  const opened = await openedFile(id)
  if (opened) await save(opened, filename)
  else await download(`/api/mail/attachments/${id}`, filename)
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
  add: (address: string) =>
    mirrored(api.post('/api/mail/trusted-senders', { address })).finally(forgetTrustedSenders),
  remove: (address: string) =>
    mirrored(
      api.delete(`/api/mail/trusted-senders?address=${encodeURIComponent(address)}`)
    ).finally(forgetTrustedSenders),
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

/** How an account signs in: its own servers and password, OAuth, or the Proton bridge. */
export type MailProvider = 'imap' | 'google' | 'microsoft' | 'proton'

export const PROVIDER_LABELS: Record<MailProvider, string> = {
  imap: 'IMAP',
  google: 'Gmail',
  microsoft: 'Microsoft 365',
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
  /** 'devices': only its owner's devices sign in to it (missing from older servers). */
  fetchedBy?: 'server' | 'devices'
  /** Always on only until then, for its vacation reply. */
  privateAgainAt?: string | null
  keepCount: number | null
  /** Messages kept now, and the oldest one's date (null when not counted). */
  kept: number | null
  oldestKept: string | null
  /** Older mail is still coming in, newest first. */
  backfilling: boolean
}

/**
 * Where a new account goes: the Chatter server; this computer only; or this
 * person's own devices, which fetch and send its mail and leave the server
 * only copies it can't read (lib/device_mail.ts).
 */
export type AccountHome = 'server' | 'local' | 'device'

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

/**
 * With a new account that the server signs in to: that its owner picked that,
 * and that it's refused if its mail wouldn't be kept encrypted there.
 */
const promised = (home: AccountHome) =>
  home === 'local' ? {} : { alwaysOn: true, ...(mailLock.value !== 'off' && { encrypted: true }) }

/** The server's calls, or this computer's engine's. */
const at = (home: AccountHome) => (home === 'local' ? local : api)

type TypedServers = { user: string; password: string; imapHost: string; smtpHost: string }

/** "smtp.example.com", or with a port: 143 and 587 start plain, and go over to TLS. */
function typedServer(typed: string, usual: { port: number; secure: boolean }) {
  const [host, port] = typed.trim().split(':')
  const own = Number(port)
  if (!own) return { host, ...usual }
  return { host, port: own, secure: own === usual.port ? usual.secure : ![143, 587].includes(own) }
}

/** An account's servers and what was typed, as a device signs in. */
export function accessOf(account: MailAccount, typed: TypedServers): MailboxAccess {
  const { imapPort, imapSecure, imapUsername, smtpPort, smtpSecure, smtpUsername } = account
  const { password } = typed
  const user = typed.user.trim() || account.emailAddress
  // The server forgets a Private mailbox's servers: then, the usual ports.
  const known = Boolean(account.imapHost)
  const incoming = typedServer(typed.imapHost, {
    port: imapPort ?? (known && !imapSecure ? 143 : 993),
    secure: known ? imapSecure : true,
  })
  const outgoing = typedServer(typed.smtpHost, {
    port: smtpPort ?? (known && !smtpSecure ? 587 : 465),
    secure: known ? smtpSecure : true,
  })
  const login = { user, password }
  const other = smtpUsername && smtpUsername !== imapUsername
  return {
    incoming,
    outgoing,
    login,
    ...(other && { outgoingLogin: { user: smtpUsername, password } }),
  }
}

export const accounts = {
  /** Both places' (this computer's have negative ids and `local`). */
  list: async () => {
    const [server, here] = await both(
      () => api.get<{ accounts: MailAccount[] }>('/api/mail/accounts'),
      () => local.get<{ accounts: MailAccount[] }>('/api/mail/accounts')
    )
    const listed = server.accounts.map((account) =>
      account.fetchedBy === 'devices'
        ? { ...account, canFetch: signedInHere(account.id), canSend: true }
        : account
    )
    return [...listed, ...(here?.accounts ?? [])]
  },
  create: (form: MailAccountForm, home: AccountHome = 'server') =>
    at(home)
      .post<{ account: MailAccount }>('/api/mail/accounts', { ...form, ...promised(home) })
      .then((r) => r.account),
  /**
   * An existing mailbox, from now on fetched by this person's devices. This
   * one signs in first; only then does the server let go of its own sign-in
   * (or the computer of its copy). False if the person closed the sign-in.
   */
  makePrivate: async (account: MailAccount, typed: TypedServers) => {
    const { emailAddress, provider } = account
    const how =
      provider === 'google' || provider === 'microsoft'
        ? { provider, address: emailAddress }
        : { access: accessOf(account, typed) }
    if (account.local) {
      const { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount } = account
      const about = { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount }
      const made = await accounts.addHere(how, { ...about, emailAddress })
      if (!made) return false
      // Its mail is on the mail server, and comes in again; what's only here (drafts) stays.
      await local.delete(`/api/mail/accounts/${engineId(account.id)}?copies=true`)
      return true
    }
    const id = await connectHere(how, async (address) => {
      if (address && address.toLowerCase() !== emailAddress.toLowerCase()) {
        throw new Error(`That’s ${address}. Sign in as ${emailAddress}.`)
      }
      await api.put(`/api/mail/accounts/${account.id}`, { emailAddress, fetchedBy: 'devices' })
      return account.id
    })
    return id !== null
  },

  /**
   * And back: the server signs in, and fetches and sends from now on. Or only
   * `until` then (ISO 8601), for a vacation reply: this device stays signed in.
   */
  makeAlwaysOn: async (account: MailAccount, typed: TypedServers, until?: string) => {
    const { id, emailAddress, provider } = account
    if (provider === 'google' || provider === 'microsoft') {
      const result = await accounts.connect(provider, 'server')
      if (result === null) return false
    } else {
      const { incoming, outgoing } = accessOf(account, typed)
      await api.put(`/api/mail/accounts/${id}`, {
        emailAddress,
        fetchedBy: 'server',
        imapHost: incoming.host,
        imapPort: incoming.port,
        imapSecure: incoming.secure,
        imapUsername: typed.user.trim() || null,
        imapPassword: typed.password,
        smtpHost: outgoing.host,
        smtpPort: outgoing.port,
        smtpSecure: outgoing.secure,
        smtpUsername: typed.user.trim() || null,
        smtpPassword: typed.password,
        ...(until && { privateAgainAt: until }),
      })
    }
    if (!until) await disconnectHere(id)
    return true
  },

  update: (id: number, form: MailAccountForm) =>
    on<{ account: MailAccount }>(id, 'PUT', (n) => `/api/mail/accounts/${n}`, form).then(
      (r) => r.account
    ),
  remove: async (id: number) => {
    await on(id, 'DELETE', (n) => `/api/mail/accounts/${n}`)
    await disconnectHere(id)
  },
  sync: async (id: number): Promise<{ fetched: number }> => {
    if (!signedInHere(id)) return on(id, 'POST', (n) => `/api/mail/accounts/${n}/sync`, {})
    const { fetched, problem } = await syncHere(id)
    if (problem) throw new Error(problem.charAt(0).toUpperCase() + problem.slice(1))
    return { fetched }
  },

  /**
   * Signs in to a mailbox on this device, and adds it: the server hears its
   * address and name, never its servers or the sign-in. Null if the person
   * closed the provider's page.
   */
  /** Signs in here at the provider, to a mailbox that's Private already. False: the person closed the page. */
  signInHere: async (account: { id: number; emailAddress: string | null; provider: string }) => {
    const provider = account.provider as 'google' | 'microsoft'
    const address = account.emailAddress ?? undefined
    const id = await connectHere({ provider, address }, async (signedIn) => {
      if (signedIn && signedIn.toLowerCase() !== address?.toLowerCase()) {
        throw new Error(`That’s ${signedIn}. Sign in as ${address}.`)
      }
      return account.id
    })
    return Boolean(id)
  },
  addHere: async (how: Parameters<typeof connectHere>[0], form: Partial<MailAccountForm> = {}) => {
    let made: MailAccount | null = null
    await connectHere(how, async (address) => {
      const reply = await api.post<{ account: MailAccount }>('/api/mail/accounts', {
        ...form,
        emailAddress: address ?? form.emailAddress,
        provider: 'provider' in how ? how.provider : 'imap',
        fetchedBy: 'devices',
        encrypted: true,
      })
      made = reply.account
      return made.id
    })
    const account = made as MailAccount | null
    return account && { ...account, canFetch: true, canSend: true }
  },

  /** Gmail and Microsoft 365: the address to open in a browser to connect. */
  oauthStart: (
    provider: 'google' | 'microsoft',
    client: 'web' | 'ios' | 'desktop',
    home: AccountHome = 'server',
    challenge: string | null = null,
    handback: number | null = null,
    again = false
  ) =>
    at(home)
      .post<{ url: string }>(`/api/mail/oauth/${provider}/start`, {
        client,
        ...(!again && promised(home)),
        ...(challenge && { challenge }),
        ...(handback && { handback }),
      })
      .then((r) => r.url),

  /**
   * Connects (or signs in again to) Gmail or Microsoft 365, straight to the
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
    provider: 'google' | 'microsoft',
    home: AccountHome = 'server',
    /** Only signs in again, to a mailbox that's Always on already. */
    again = false
  ): Promise<MailAccount | 'opened' | null> => {
    const client = clientKind()
    if (home === 'server' && client !== 'web') {
      const { verifier, challenge } = await verifierAndChallenge()
      // The desktop app takes the token back on 127.0.0.1 (desktop/src/handback.ts).
      const handback = client === 'desktop' ? await handbackPort() : null
      const url = await accounts.oauthStart(provider, client, home, challenge, handback, again)
      const token = await connectAndWait(url)
      if (!token) return null
      const claimed = await api.post<{ account: MailAccount }>('/api/mail/oauth/claim', {
        token,
        verifier,
      })
      return claimed.account
    }
    await openConnectPage(await accounts.oauthStart(provider, client, home, null, null, again))
    return 'opened'
  },

  /** Proton Mail, signed in a step at a time through the server's bridge or this computer's. */
  protonLogin: (username: string, password: string, home: AccountHome = 'server') =>
    at(home).post<ProtonStep>('/api/mail/proton/login', {
      username,
      password,
      ...promised(home),
    }),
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

/* Rules on mail the server can't read: matched here, and it does what they say. */

type InboxMessage = MessageSummary & { cc: Address[]; text: string }

const inboxPage = async (page: number) => {
  const reply = await api.get<{ messages: InboxMessage[]; hasMore: boolean }>(
    `/api/mail/rules/inbox?page=${page}`
  )
  return { ...reply, messages: await openWithText(reply.messages) }
}

/** How many of the Inbox's newest messages a rule is tried on. */
const PREVIEWED = 25

async function previewHere(form: RuleForm): Promise<Preview> {
  const newest = await inboxPage(1)
  const messages = newest.messages.slice(0, PREVIEWED)
  const matches: MessageSummary[] = []
  try {
    for (const message of messages) if (await matchesHere(form, message)) matches.push(message)
  } catch (error) {
    return { checked: 1, error: (error as Error).message, matches: [] }
  }
  return { checked: messages.length, error: null, matches }
}

async function runHere(id: number) {
  const all = await rules.list()
  const rule = all.find((r) => r.id === id)
  if (!rule) throw new Error('That rule is gone.')
  const ids: number[] = []
  let checked = 0
  for (let page = 1, more = true; more; page++) {
    const { messages, hasMore } = await inboxPage(page)
    for (const message of messages) if (await matchesHere(rule, message)) ids.push(message.id)
    checked += messages.length
    more = hasMore
  }
  const { changed } = ids.length
    ? await api.post<{ changed: number }>(`/api/mail/rules/${id}/apply`, { ids })
    : { changed: 0 }
  return { checked, changed }
}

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
      () =>
        mailLock.value === 'off'
          ? api.post<Preview>('/api/mail/rules/preview', form)
          : previewHere(form),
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
      () => (mailLock.value === 'off' ? api.post<Run>(`/api/mail/rules/${id}/run`) : runHere(id)),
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

/** The local AI on the Chatter server, or on this computer (lib/ai_here.ts). */
export type AiHome = 'server' | 'here'

export const ai = {
  models: () => api.get<AiInfo>('/api/mail/ai/models'),
  download: (key: string, home: AiHome) => aiAt(home).post(`/api/mail/ai/models/${key}/download`),
  remove: (key: string, home: AiHome) => aiAt(home).delete(`/api/mail/ai/models/${key}`),
  try: (key: string, question: string, messageId: number, home: AiHome) =>
    home === 'here'
      ? tryHere(messageId, question, key)
      : withItemKeys(messageId, { files: false }, (keys) =>
          api.post<{ answer: boolean; ms: number }>(`/api/mail/ai/models/${key}/try`, {
            question,
            messageId,
            ...(keys && { keys }),
          })
        ),
}

const aiAt = (home: AiHome) => (home === 'here' ? local : api)
