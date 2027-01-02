/**
 * Mail as the app sees it, and the calls that change it (see start/routes.ts).
 *
 * Each call goes where its message lives, or to all of them and is put
 * together (lib/sources.ts): the Chatter server, this device's copy of the
 * person's Private mail (lib/private_mail.ts), or in the desktop app the mail
 * engine for mailboxes kept on the computer (lib/local_engine.ts).
 */
import { api, download, request } from '~/mail/lib/http'
import { fetchFile } from '~/lib/download'
import { saveFile } from '~/lib/images'
import { handbackPort } from '~/lib/desktop'
import {
  clientKind,
  connectAndWait,
  openConnectPage,
  verifierAndChallenge,
  type UnreadMail,
} from '~/lib/native'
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
  everywhere,
  askEngine,
  both,
  homeOf,
  localMail,
  mergedPage,
  serverMail,
  split,
  where,
} from '~/mail/lib/sources'
import {
  forgetTrustedSenders,
  openReply,
  openWithText,
  openedFile,
  picturesOf,
  rememberFile,
  withItemKeys,
  type Pictures,
} from '~/mail/lib/sealed'
import {
  connectHere,
  disconnectHere,
  fetchesMail,
  problemHere,
  sentence,
  signedInHere,
  restHere,
  syncAllHere,
  syncHere,
  tryAccess,
  type SignIn,
} from '~/mail/lib/device_mail'
import {
  around,
  flushPrivateMail,
  type Here,
  inPrivate,
  privateMail,
} from '~/mail/lib/private_mail'
import { mailLock } from '~/mail/lib/encryption_state'
import { appState } from '~/mail/lib/app_state'
import { answersHere, matchesHere, tryHere, type AiInfo } from '~/mail/lib/ai_here'
import { searchHere, searchPrivate, suggestPeople } from '~/mail/lib/local_search'
import type { Seal } from '@shared/e2ee/mail'
import type { NewFile } from '@shared/mail/private/writing'
import { type Address, formatAddressList } from '@shared/mail/addresses'
import type { RuleAction, RuleCondition } from '@shared/mail/rules'
import { FOLDERS, type Folder, type ListFolder, customFolderOfList } from '@shared/mail/folders'
import type { FlagColor } from '@shared/mail/flags'
import { inviteFile } from '@shared/mail/files'
import { textToComposedHtml } from '@shared/mail/compose_html'
import type { MailboxAccess } from '@shared/mail/device/jobs'
import type { Copied } from '@shared/mail/private/settings'
import { ownFolderCalled } from '@shared/mail/private/courier'
import { isVaultNumber } from '@shared/mail/vault/seal'
import { NOT_ACCEPTED, isYahooServer, notYahoo, yahooAccess } from '@shared/mail/yahoo'
import { NOT_ACCEPTED as GMAIL_NOT_ACCEPTED, gmailAccess, notGmail } from '@shared/mail/gmail'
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
 * One of your own folders, numbered for where `messageId` lives: the folder of
 * that name there (made first if that side has none yet).
 */
async function folderFor(messageId: number, folderId: number | undefined) {
  if (folderId === undefined) return undefined
  const home = homeOf(messageId)
  if (home === 'local') return customFolders.folderHere(folderId)
  if (home === 'server' && homeOf(folderId) === 'server') return folderId
  const name = await customFolders.nameOf(folderId)
  if (home === 'vault') return inPrivate(({ vault }) => ownFolderCalled(vault, name).id)
  const { folder } = await api.post<{ folder: CustomFolder }>('/api/mail/custom-folders', { name })
  return folder.id
}

/**
 * A message whose folder has the number it has where it's kept, as the Email
 * tab numbers folders. So does the rest of its conversation, which can be in
 * other folders.
 */
const inFolders = <M extends { customFolderId: number | null; thread?: MessageSummary[] }>(
  kept: 'vaultId' | 'localId',
  message: M
): M => ({
  ...message,
  customFolderId: customFolders.merged(kept, message.customFolderId),
  ...(message.thread && { thread: message.thread.map((one) => inFolders(kept, one)) }),
})
const fromVault = <M extends { customFolderId: number | null; thread?: MessageSummary[] }>(
  message: M
) => inFolders('vaultId', message)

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
  const fix = (m: any) => (m && 'customFolderId' in m ? inFolders('localId', m) : m)
  const out: any = reply && typeof reply === 'object' ? { ...reply } : reply
  if (out?.message) out.message = fix(out.message)
  if (Array.isArray(out?.messages)) out.messages = out.messages.map(fix)
  return out
}

/* ---------------------------------- Drafts --------------------------------- */

const NO_COUNTS = { total: 0, unread: 0 }
const noFolders = () =>
  Object.fromEntries(FOLDERS.map((folder) => [folder, { ...NO_COUNTS }])) as FolderCounts

/** The mailbox a new message is from, unless the person picks another. */
export function defaultSender() {
  const sending = appState.mail?.accounts.filter((account) => account.canSend) ?? []
  return sending.find((account) => account.isDefault) ?? sending[0] ?? null
}

/** Where a new draft is kept: with the message it answers, else where it's sent from. */
function draftHome(fields: { from?: number | null; replyTo?: number }) {
  const { replyTo, from } = fields
  if (replyTo) return homeOf(replyTo)
  const sender = from ?? defaultSender()?.id
  if (sender) return homeOf(sender)
  // From nobody yet: not to the server, if there's anywhere better.
  return privateMail.here ? 'vault' : 'server'
}

/** Its text goes along with a draft that's kept by its sender from now on. */
async function moveDraft(
  id: number,
  to: 'server' | 'local' | 'vault',
  fields: Partial<DraftFields>
) {
  const from = homeOf(id)
  let parts: { inReplyTo: string | null; references: string | null; files: NewFile[] }
  if (from === 'vault') parts = await inPrivate(({ writing }) => writing.parts(id))
  else {
    const { inReplyTo, attachments } = await mail.show(id)
    const files = await Promise.all(
      attachments.map(async (file) => ({
        filename: file.filename,
        contentType: file.contentType,
        contentId: null,
        content: await attachmentFile(file.id)
          .then((one) => one.arrayBuffer())
          .then((bytes) => new Uint8Array(bytes)),
      }))
    )
    parts = { inReplyTo, references: inReplyTo, files }
  }
  let made: FullMessage
  if (to === 'vault') {
    made = await inPrivate(({ writing }) => writing.takeOver(fields, parts))
  } else {
    const { files, ...thread } = parts
    const post = to === 'server' ? api.post : local.post
    if (to === 'server') serverMail.keeps = true
    const reply = await post<{ message: FullMessage }>('/api/mail/drafts', { ...fields, ...thread })
    ;({ message: made } = await openReply(reply))
    for (const { filename, contentType, content } of files) {
      const file = new File([content as Uint8Array<ArrayBuffer>], filename, { type: contentType })
      await mail.attach(made.id, file)
    }
    if (files.length) made = await mail.show(made.id)
  }
  if (from === 'vault') await inPrivate(({ writing }) => writing.drop(id))
  else {
    // Once to Trash, and once more to be gone.
    await mail.remove(id)
    await mail.remove(id)
  }
  return made
}

export const mail = {
  folders: async () => {
    type Counts = { folders: FolderCounts; mailboxes?: MailboxCounts }
    const [server, here, own] = await everywhere<Counts, Counts, Counts>(
      { folders: noFolders() },
      () => api.get<Counts>('/api/mail/folders'),
      () => local.get<Counts>('/api/mail/folders'),
      (vault) => vault.mail.folders() as Counts
    )
    const mailboxes: MailboxCounts = { ...server.mailboxes, ...own?.mailboxes }
    // Accounts kept on this computer have negative ids here.
    for (const [id, count] of Object.entries(here?.mailboxes ?? {})) mailboxes[-Number(id)] = count
    const folders = addCounts(
      addCounts(server.folders, here?.folders ?? null),
      own?.folders ?? null
    )
    // For the iPhone app's icon, which counts each while the app is closed.
    const unread: UnreadMail = { server: server.folders.inbox.unread }
    if (own) unread.own = own.folders.inbox.unread
    else if (privateMail.status === 'none') unread.own = 0
    return { folders, mailboxes, unread }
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
    const home = account ? homeOf(account) : null
    const elsewhere = (one: 'server' | 'local' | 'vault') =>
      (home !== null && home !== one) || Boolean(ids && !ids[one])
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
        elsewhere('server')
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
        elsewhere('local')
          ? Promise.resolve(none(page))
          : local.get<ListPage>(query(page, ids?.local)).then(withMergedFolders),
      async (here, page) => {
        if (elsewhere('vault')) return none(page)
        const { q, label, filter, notify } = options
        const place = { label, filter, customFolder: ids?.vault, account, notify }
        const found =
          (q ? await searchPrivate(folder, q, page, place) : null) ??
          here.mail.list({ folder, page, q, ...place })
        return { ...found, messages: found.messages.map(fromVault) }
      }
    )
  },

  show: (id: number, options: { images?: boolean } = {}): Promise<FullMessage> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.show(id, options)).then(fromVault)
      : on<{ message: FullMessage }>(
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
  ): Promise<MessageSummary> =>
    folderFor(id, changes.customFolderId).then((customFolderId) => {
      const all = { ...changes, ...(customFolderId !== undefined && { customFolderId }) }
      if (isVaultNumber(id)) return inPrivate((here) => here.mail.update(id, all)).then(fromVault)
      const path = (n: number) => `/api/mail/messages/${n}`
      return on<{ message: MessageSummary }>(id, 'PATCH', path, all).then((r) => r.message)
    }),

  remove: (id: number) =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.remove(id))
      : on<{ deleted: boolean }>(id, 'DELETE', (n) => `/api/mail/messages/${n}`),

  restore: (id: number): Promise<MessageSummary> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.restore(id)).then(fromVault)
      : on<{ message: MessageSummary }>(
          id,
          'POST',
          (n) => `/api/mail/messages/${n}/restore`,
          {}
        ).then((r) => r.message),

  emptyTrash: async () => {
    const [server, here, own] = await everywhere(
      { deleted: 0 },
      () => api.delete<{ deleted: number }>('/api/mail/trash'),
      () => local.delete<{ deleted: number }>('/api/mail/trash'),
      (vault) => vault.mail.emptyTrash()
    )
    return { deleted: server.deleted + (here?.deleted ?? 0) + (own?.deleted ?? 0) }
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
    const [server, here, own] = await Promise.all([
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
      parts.vault.length
        ? body(parts.vault).then((how) =>
            inPrivate((vault) => vault.mail.bulk(parts.vault, action, how))
          )
        : { changed: 0, deleted: 0 },
    ])
    return {
      changed: server.changed + here.changed + own.changed,
      deleted: server.deleted + here.deleted + own.deleted,
    }
  },

  setLabels: (id: number, labelIds: number[]): Promise<MessageSummary> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.setLabels(id, labelIds)).then(fromVault)
      : on<{ message: MessageSummary }>(id, 'PUT', (n) => `/api/mail/messages/${n}/labels`, {
          labelIds,
        }).then((r) => r.message),

  /** Everything in a folder, or in one mailbox's own part of it. */
  markAllRead: async (folder: Folder, account: number | null = null) => {
    const path = `/api/mail/folders/${folder}/read`
    if (account && isVaultNumber(account)) {
      return inPrivate((here) => here.mail.markAllRead(folder, account))
    }
    if (account) {
      const its = `${path}?account=${Math.abs(account)}`
      return where(
        account,
        () => api.post<{ changed: number }>(its),
        () => local.post<{ changed: number }>(its)
      )
    }
    const [server, here, own] = await everywhere(
      { changed: 0 },
      () => api.post<{ changed: number }>(path),
      () => local.post<{ changed: number }>(path),
      (vault) => vault.mail.markAllRead(folder)
    )
    return { changed: server.changed + (here?.changed ?? 0) + (own?.changed ?? 0) }
  },

  snooze: (id: number, until: Date): Promise<MessageSummary> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.snooze(id, until.toISOString())).then(fromVault)
      : on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/snooze`, {
          until: until.toISOString(),
        }).then((r) => r.message),

  unsnooze: (id: number): Promise<MessageSummary> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.unsnooze(id)).then(fromVault)
      : on<{ message: MessageSummary }>(
          id,
          'POST',
          (n) => `/api/mail/messages/${n}/unsnooze`,
          {}
        ).then((r) => r.message),

  mute: (id: number, muted: boolean): Promise<MessageSummary> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.mail.mute(id, muted)).then(fromVault)
      : on<{ message: MessageSummary }>(id, 'POST', (n) => `/api/mail/messages/${n}/mute`, {
          muted,
        }).then((r) => r.message),

  unsubscribe: async (
    id: number
  ): Promise<{ method: UnsubscribeOption['method']; done: boolean; to?: string }> =>
    isVaultNumber(id)
      ? inPrivate((here) => here.writing.unsubscribe(id))
      : onOpened(id, 'POST', (n) => `/api/mail/messages/${n}/unsubscribe`, {}),

  /**
   * Moves it to Junk and makes a rule for its sender, wherever rules are kept.
   * The server does both itself for a message of its own.
   */
  block: async (id: number, sender?: string) => {
    type Blocked = { rule: { id: number; name: string } | null; message?: MessageSummary }
    if (isVaultNumber(id)) {
      const from = await inPrivate((here) => here.mail.find(id)[1].from)
      const rule = from ? await blockSender(from.address.toLowerCase()) : null
      const message = await inPrivate((here) => here.mail.block(id, rule?.id ?? null))
      return { rule, message: fromVault(message) } as Blocked
    }
    const reply = await on<Blocked>(id, 'POST', (n) => `/api/mail/messages/${n}/block`, {
      // The rule needs to know whom to look out for, which the server can't read here.
      ...(mailLock.value !== 'off' && sender && { address: sender }),
    })
    const address = reply.message?.from?.address?.toLowerCase()
    if (id > 0) {
      scheduleMirror()
      return reply
    }
    if (!reply.rule || !address) return reply
    return { ...reply, rule: await blockSender(address, reply.rule.name) }
  },

  rsvp: async (id: number, response: 'accepted' | 'tentative' | 'declined') =>
    isVaultNumber(id)
      ? inPrivate((here) => here.writing.rsvp(id, response))
      : onOpened<{ response: string }>(
          id,
          'POST',
          (n) => `/api/mail/messages/${n}/rsvp`,
          { response },
          { files: true }
        ),

  cancelSend: async (id: number): Promise<FullMessage> => {
    if (isVaultNumber(id)) return inPrivate((here) => here.writing.cancel(id))
    const path = (n: number) => `/api/mail/messages/${n}/cancel-send`
    const { message } = await on<{ message: FullMessage }>(id, 'POST', path, {})
    return message
  },

  contacts: async (q: string) => {
    const path = `/api/mail/contacts?q=${encodeURIComponent(q)}`
    const [server, here, own] = await everywhere(
      { contacts: [] as Address[] },
      // From mail the server can't read, the suggestions are made here.
      () =>
        mailLock.value === 'off'
          ? api.get<{ contacts: Address[] }>(path)
          : suggestPeople(q).then((contacts) => ({ contacts })),
      () => local.get<{ contacts: Address[] }>(path),
      (vault) => vault.mail.contacts(q)
    )
    const found = [...(own ?? []), ...server.contacts, ...(here?.contacts ?? [])]
    const seen = new Set<string>()
    return found.filter(({ address }) => {
      const key = address.toLowerCase()
      return !seen.has(key) && seen.add(key)
    })
  },

  /**
   * A new draft, where it'll be sent from: this computer when its From (or
   * the message it answers) is kept here, else the server.
   */
  createDraft: async (
    fields: Partial<DraftFields> & { replyTo?: number; mode?: ReplyMode } = {}
  ): Promise<FullMessage> => {
    const home = draftHome(fields)
    if (home === 'vault') {
      const { replyTo, mode, ...given } = fields
      return inPrivate(async ({ writing }) =>
        writing.create({ ...given, mode }, replyTo ? await writing.source(replyTo) : null)
      )
    }
    if (home === 'local') {
      return local.post<{ message: FullMessage }>('/api/mail/drafts', fields).then((r) => r.message)
    }
    serverMail.keeps = true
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

  /**
   * Saves what's written. A draft is kept where it's sent from: picking a
   * Private mailbox takes it off the server. It has another id then.
   */
  saveDraft: async (id: number, fields: Partial<DraftFields>): Promise<FullMessage> => {
    if (isVaultNumber(id)) return inPrivate((here) => here.writing.save(id, fields))
    const to = fields.from ? homeOf(fields.from) : null
    if (to && to !== homeOf(id)) return moveDraft(id, to, fields)
    const { message } = await onOpened<{ message: FullMessage }>(
      id,
      'PUT',
      (n) => `/api/mail/drafts/${n}`,
      fields
    )
    return message
  },

  /** Now, after `delay` seconds (to undo), or at `sendAt`. Answers with its id from now on. */
  send: async (
    draft: number,
    fields: Partial<DraftFields> & { delay?: number; sendAt?: string }
  ): Promise<{ id: number }> => {
    const { delay, sendAt, ...text } = fields
    let id = draft
    const to = fields.from ? homeOf(fields.from) : null
    if (to && to !== homeOf(id)) ({ id } = await moveDraft(id, to, text))
    if (isVaultNumber(id)) {
      await inPrivate((here) => here.writing.send(id, text, { delay, sendAt }))
      return { id }
    }
    await onOpened<{ message: FullMessage; scheduled?: boolean }>(
      id,
      'POST',
      (n) => `/api/mail/drafts/${n}/send`,
      fields,
      { files: true }
    )
    return { id }
  },

  /** Nobody could tell whether it went, and its owner has looked. */
  settleSent: async (id: number, went: boolean) => {
    await inPrivate((here) => here.writing.settle(id, went))
  },

  editAsNew: async (id: number): Promise<FullMessage> => {
    if (isVaultNumber(id)) return inPrivate((here) => here.writing.editAsNew(id))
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
    if (isVaultNumber(draftId)) {
      const { name: filename, type } = file
      const content = new Uint8Array(await file.arrayBuffer())
      const contentType = type || 'application/octet-stream'
      return inPrivate((here) =>
        here.writing.attach(draftId, { filename, contentType, contentId: null, content })
      )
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

  detach: (attachmentId: number) =>
    isVaultNumber(attachmentId)
      ? inPrivate((here) => here.writing.detach(attachmentId))
      : on(attachmentId, 'DELETE', (n) => `/api/mail/attachments/${n}`),

  /**
   * Every mailbox's Inbox, and its part of the list that's `open`. The rest goes
   * on by itself (`more`), and `syncRest` waits for it.
   */
  sync: async (open: ListFolder) => {
    // One of your own folders has its own id on each side (or none there).
    const custom = customFolderOfList(open)
    const ids = custom ? customFolders.ids(custom) : null
    const at = (home: 'server' | 'local' | 'vault') =>
      !ids ? open : ids[home] ? `folder-${ids[home]}` : undefined
    const [[server, here], own] = await Promise.all([
      both(
        serverMail.keeps
          ? () => api.post<Sync>('/api/mail/sync', { inbox: true, open: at('server') })
          : async (): Promise<Sync> => ({ fetched: 0, error: null, configured: false }),
        () => local.post<Sync>('/api/mail/sync', { inbox: true, open: at('local') })
      ),
      syncAllHere(at('vault')),
    ])
    return {
      fetched: server.fetched + (here?.fetched ?? 0) + own.fetched,
      error: [server.error, here?.error, own.error].filter(Boolean).join('; ') || null,
      configured: server.configured || Boolean(here?.configured),
      more: Boolean(server.more || here?.more || own.more),
    }
  },

  /**
   * Every mailbox's other folders and older mail, after `sync`. Never rejects:
   * what went wrong is with the mailbox in Settings, and the next check tries again.
   */
  syncRest: async () => {
    const wait = async (ask: () => Promise<Sync>) => {
      try {
        for (let more: boolean | undefined = true; more;) ({ more } = await ask())
      } catch {
        // Not reached, or a mailbox had a problem.
      }
    }
    await Promise.all([
      serverMail.keeps ? wait(() => api.get<Sync>('/api/mail/sync')) : undefined,
      askEngine().then((inUse) =>
        inUse ? wait(() => local.get<Sync>('/api/mail/sync')) : undefined
      ),
      restHere(),
    ])
  },
}

/** `more`: other folders and older mail are still coming in. An older server never says. */
type Sync = { fetched: number; error: string | null; configured: boolean; more?: boolean }

/* ------------------------- Files, from where they are ------------------------ */

/**
 * A message's own file (its .eml, an invite's .ics), from where the message
 * lives. For one kept encrypted, the server makes the .eml with its keys, and
 * the invite (`attachments`) is opened here.
 */
export async function messageFile(
  id: number,
  file: 'eml' | 'invite.ics',
  attachments: AttachmentInfo[] = []
): Promise<Blob> {
  if (id < 0) return fetchLocalFile(`/api/mail/messages/${-id}/${file}`)
  if (isVaultNumber(id)) {
    const invite = file === 'invite.ics' ? inviteFile(attachments) : null
    if (invite) return attachmentFile(invite.id)
    const raw = await inPrivate((here) => here.writing.eml(id))
    return new Blob([raw as Uint8Array<ArrayBuffer>], { type: 'message/rfc822' })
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
  attachments: AttachmentInfo[] = []
) {
  if (id < 0) return downloadLocal(`/api/mail/messages/${-id}/${file}`, filename)
  await save(await messageFile(id, file, attachments), filename)
}

/** A file on a message, from where that lives. */
async function attachmentFile(id: number): Promise<Blob> {
  if (id < 0) return fetchLocalFile(`/api/mail/attachments/${-id}`)
  if (!isVaultNumber(id)) {
    return (await openedFile(id)) ?? fetchFile(`/api/mail/attachments/${id}`)
  }
  const { content, contentType } = await inPrivate((here) => here.mail.attachment(id))
  return new Blob([content as Uint8Array<ArrayBuffer>], {
    type: contentType || 'application/octet-stream',
  })
}

export async function downloadAttachment(id: number, filename: string) {
  if (id < 0) return downloadLocal(`/api/mail/attachments/${-id}`, filename)
  const opened = isVaultNumber(id) ? await attachmentFile(id) : await openedFile(id)
  if (opened) await save(opened, filename)
  else await download(`/api/mail/attachments/${id}`, filename)
}

/* ------------------------------- Settings' home ------------------------------ */

/**
 * Labels, folders of your own, rules, templates and trusted senders are kept
 * on the Chatter server while that has mail of yours to use them on. For
 * someone with Private mailboxes alone they're in the vault, and the server
 * has none of them.
 */
const inVault = () => Boolean(privateMail.here) && !serverMail.keeps

const settled = <T>(change: Promise<T>) =>
  change.then((result) => {
    scheduleMirror()
    return result
  })

/** A change to a setting, wherever they're kept. The other places then follow. */
const change = <T>(onServer: () => Promise<T>, inTheVault: (here: Here) => T | Promise<T>) =>
  settled(inVault() ? inPrivate(inTheVault) : onServer())

const read = <T>(onServer: () => Promise<T>, inTheVault: (here: Here) => T | Promise<T>) =>
  inVault() ? inPrivate(inTheVault) : onServer()

const SETTINGS = '/api/mail/settings'

let mirrorTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Brings the copies up to date: the vault's, when the server has the settings,
 * and those of the engine for mailboxes kept on this computer
 * (MailMirrorController). Sent whole, shortly after any of them changes.
 */
export async function mirrorSettings() {
  const engineHere = await askEngine()
  if (!engineHere && (!privateMail.here || inVault())) return
  const all = await read(
    () => api.get<Copied>(SETTINGS),
    (here) => here.settings.exported()
  )
  if (!inVault() && privateMail.here) await inPrivate((here) => here.settings.mirror(all))
  if (!engineHere) return
  const reply = await api.get<{ vacation: Vacation }>('/api/mail/vacation')
  await localRequest('PUT', '/api/mail/mirror', { ...all, vacation: reply.vacation })
}

function scheduleMirror() {
  if (!localMail.inUse && (!privateMail.here || inVault())) return
  if (mirrorTimer) clearTimeout(mirrorTimer)
  mirrorTimer = setTimeout(() => {
    mirrorTimer = null
    mirrorSettings().catch((error) => {
      if (localMail.inUse) {
        localMail.problem = `Settings didn't reach this computer's mailboxes: ${(error as Error).message}`
      }
    })
  }, 300)
}

/**
 * Moves the settings to where they belong now, if that changed: a first Always
 * on mailbox, or the last one gone. And finishes a mailbox's way to the server
 * that began here (`accounts.makeAlwaysOn`). Called as the tab loads.
 */
export async function settleHome() {
  const { here } = privateMail
  const state = appState.mail
  if (!here || !state) return
  const { settings, vault } = here
  for (const box of settings.mailboxes()) {
    if (!box.leaving) continue
    const now = state.accounts.find(
      ({ id, emailAddress }) =>
        homeOf(id) === 'server' && emailAddress?.toLowerCase() === box.emailAddress
    )
    if (now) await leftForServer(box.id, now.id)
  }
  if (serverMail.keeps && settings.home === 'vault') {
    const all = settings.exported()
    if (Object.values(all).some((list) => list.length)) {
      const { labels: ids } = await api.post<{ labels: [number, number][] }>(SETTINGS, all)
      settings.renumberLabels(new Map(ids))
    }
    settings.home = 'server'
    await vault.flush()
  } else if (!serverMail.keeps && settings.home === 'server') {
    settings.mirror(await api.get<Copied>(SETTINGS))
    settings.home = 'vault'
    await vault.flush()
  }
  if (!serverMail.keeps) await api.delete(SETTINGS)
  else if (settings.home === 'server') await mirrorSettings()
}

/** A Private mailbox that the server has now: here it goes, with its mail. */
async function leftForServer(id: number, now: number) {
  await disconnectHere(id)
  // Signed in at the provider, the server knows its address and little else yet.
  const box = privateAccounts().find((one) => one.id === id)
  if (box && box.provider !== 'imap') {
    const { displayName, signature, ...about } = aboutMailbox(box)
    await api.put(`/api/mail/accounts/${now}`, {
      ...{ ...about, emailAddress: box.emailAddress },
      ...(displayName && { displayName }),
      ...(signature && { signature }),
    })
  }
  await inPrivate((here) => here.settings.removeMailbox(id, { mail: true, now }))
  await renumberAccount(id, now)
}

/** Rules about a mailbox go on being about it, with its new number. */
async function renumberAccount(before: number, now: number) {
  for (const { id, ...rule } of await rules.list()) {
    const about = rule.conditions.some((one) => one.field === 'account' && one.value === before)
    if (!about) continue
    const conditions = rule.conditions.map((one) =>
      one.field === 'account' && one.value === before ? { ...one, value: now } : one
    )
    await rules.update(id, { ...rule, conditions })
  }
}

/* ----------------------------- Folders of your own ---------------------------- */

/**
 * Your own folders. Mailboxes kept on this computer and Private ones have
 * their own (made as they're found on those mailboxes); a folder of the same
 * name in several places shows once. Its id is the server's, else the vault's,
 * or negative when only the engine has it. `localId` and `vaultId` are the
 * folders of that name there, if any.
 */
export type MergedFolder = CustomFolder & { localId: number | null; vaultId: number | null }

let folderNames = new Map<number, MergedFolder>()

export const customFolders = {
  list: async (): Promise<MergedFolder[]> => {
    const [server, here, own] = await everywhere(
      { folders: [] as CustomFolder[] },
      () => api.get<{ folders: CustomFolder[] }>('/api/mail/custom-folders'),
      () => localRequest<{ folders: CustomFolder[] }>('GET', '/api/mail/custom-folders'),
      (vault) => vault.settings.folders()
    )
    const byName = new Map<string, MergedFolder>()
    const add = (folder: CustomFolder, ids: Partial<MergedFolder>, id: number) => {
      const key = folder.name.toLowerCase()
      const known = byName.get(key)
      byName.set(key, {
        ...(known ?? { id, name: folder.name, localId: null, vaultId: null }),
        ...ids,
        total: (known?.total ?? 0) + folder.total,
        unread: (known?.unread ?? 0) + folder.unread,
      })
    }
    for (const folder of server.folders) add(folder, {}, folder.id)
    for (const folder of own ?? []) add(folder, { vaultId: folder.id }, folder.id)
    for (const folder of here?.folders ?? []) add(folder, { localId: folder.id }, -folder.id)
    const merged = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
    folderNames = new Map(merged.map((f) => [f.id, f]))
    return merged
  },
  create: (name: string): Promise<CustomFolder> =>
    change(
      () =>
        api
          .post<{ folder: CustomFolder }>('/api/mail/custom-folders', { name })
          .then((r) => r.folder),
      (here) => here.settings.addFolder(name)
    ),
  rename: async (id: number, name: string): Promise<CustomFolder> => {
    const folder = folderNames.get(id)
    await Promise.all([
      homeOf(id) === 'server' ? api.put(`/api/mail/custom-folders/${id}`, { name }) : null,
      folder?.localId
        ? localRequest('PUT', `/api/mail/custom-folders/${folder.localId}`, { name })
        : null,
      folder?.vaultId
        ? inPrivate((here) => here.settings.renameFolder(folder.vaultId!, name))
        : null,
    ])
    scheduleMirror()
    return { ...folder!, name: name.trim() }
  },
  remove: async (id: number) => {
    const folder = folderNames.get(id)
    const none = { moved: 0 }
    const moved = await Promise.all([
      homeOf(id) === 'server'
        ? api.delete<{ moved: number }>(`/api/mail/custom-folders/${id}`)
        : none,
      folder?.localId
        ? localRequest<{ moved: number }>('DELETE', `/api/mail/custom-folders/${folder.localId}`)
        : none,
      folder?.vaultId ? inPrivate((here) => here.settings.removeFolder(folder.vaultId!)) : none,
    ])
    return { moved: moved.reduce((sum, one) => sum + one.moved, 0) }
  },
  /** The ids to ask each side with, for a folder's list. */
  ids: (id: number) => ({
    server: homeOf(id) === 'server' ? id : null,
    local: id < 0 ? -id : (folderNames.get(id)?.localId ?? null),
    vault: isVaultNumber(id) ? id : (folderNames.get(id)?.vaultId ?? null),
  }),
  nameOf: async (id: number) => {
    const known = folderNames.get(id)?.name
    const name =
      known ?? (await customFolders.list().then((of) => of.find((f) => f.id === id)?.name))
    if (!name) throw new Error('That folder is gone.')
    return name
  },
  /** A side's own folder id, as the Email tab numbers folders. */
  merged: (side: 'localId' | 'vaultId', id: number | null) => {
    if (!id) return id
    for (const folder of folderNames.values()) if (folder[side] === id) return folder.id
    return side === 'localId' ? -id : id
  },
  /** The engine's folder for one the Email tab shows (made there if it has none yet). */
  folderHere: async (id: number): Promise<number> => {
    if (id < 0) return -id
    const localId = folderNames.get(id)?.localId
    if (localId) return localId
    const name = await customFolders.nameOf(id)
    const path = '/api/mail/custom-folders'
    const made = await localRequest<{ folder: CustomFolder }>('POST', path, { name }).catch(
      async () => {
        // Made there meanwhile (by a sync): look it up.
        const there = await localRequest<{ folders: CustomFolder[] }>('GET', path)
        const same = there.folders.find((f) => f.name.toLowerCase() === name.toLowerCase())
        if (!same) throw new Error(`Couldn't make the folder ${name} on this computer.`)
        return { folder: same }
      }
    )
    return made.folder.id
  },
}

/* --------------------------------- Vacation -------------------------------- */

/** The one for all Always on mailboxes, or with `mailbox` that one's own, which takes its place while on. */
const vacationUrl = (mailbox?: number) =>
  mailbox ? `/api/mail/accounts/${mailbox}/vacation` : '/api/mail/vacation'

export const vacation = {
  show: (mailbox?: number) =>
    api.get<{ vacation: Vacation }>(vacationUrl(mailbox)).then((r) => r.vacation),
  save: (form: Vacation, mailbox?: number) =>
    settled(api.put<{ vacation: Vacation }>(vacationUrl(mailbox), form)).then((r) => r.vacation),
}

/** A vacation reply that the server sends for a Private mailbox, for its dates alone. */
export type Responder = {
  id: number
  address: string
  subject: string
  body: string
  startsAt: string
  endsAt: string
  problem: string | null
}

/**
 * For a Private mailbox at a provider with no vacation reply of its own to
 * turn on: the server has the sign-in while it's on, once the person agreed.
 */
export const responders = {
  /** The one for this address, if there is one. */
  show: async (address: string) => {
    const { responders: all } = await api.get<{ responders: Responder[] }>('/api/mail/responders')
    return all.find((one) => sameAddress(one.address, address)) ?? null
  },
  /** `account`'s servers are the ones it was added with, unless others were typed. */
  save: async (account: MailAccount, typed: TypedServers, form: Vacation) => {
    const access = accessOf(account, typed)
    if (fetchesMail) await tryAccess(access)
    const { incoming, outgoing, login, outgoingLogin = login } = access
    const { subject, body, startsAt, endsAt } = form
    const { responder } = await api.post<{ responder: Responder }>('/api/mail/responders', {
      address: account.emailAddress,
      name: account.displayName || appState.user?.fullName || null,
      access: { incoming: { ...incoming, ...login }, outgoing: { ...outgoing, ...outgoingLogin } },
      ...{ subject: subject || null, body, startsAt: startsAt ?? new Date().toISOString(), endsAt },
      agreed: true,
    })
    return responder
  },
  remove: (id: number) => api.delete(`/api/mail/responders/${id}`),
}

/* --------------------------------- Labels --------------------------------- */

export const labels = {
  /** With their counts from everywhere (labels have the same ids there, see mirrorSettings). */
  list: async (): Promise<Label[]> => {
    const [server, here, own] = await everywhere(
      { labels: [] as Label[] },
      () => api.get<{ labels: Label[] }>('/api/mail/labels'),
      () => local.get<{ labels: Label[] }>('/api/mail/labels'),
      (vault) => vault.settings.labels()
    )
    if (inVault()) return addCountsById(own ?? [], here?.labels ?? null)
    return addCountsById(addCountsById(server.labels, here?.labels ?? null), own)
  },
  create: (form: { name: string; color: FlagColor }): Promise<Label> =>
    change(
      () => api.post<{ label: Label }>('/api/mail/labels', form).then((r) => r.label),
      (here) => here.settings.addLabel(form)
    ),
  update: (id: number, form: { name: string; color: FlagColor }): Promise<Label> =>
    change(
      () => api.put<{ label: Label }>(`/api/mail/labels/${id}`, form).then((r) => r.label),
      (here) => here.settings.changeLabel(id, form)
    ),
  remove: (id: number): Promise<void> =>
    change(
      () => api.delete(`/api/mail/labels/${id}`),
      (here) => here.settings.removeLabel(id)
    ),
}

/* -------------------------------- Templates ------------------------------- */

export const templates = {
  list: (): Promise<Template[]> =>
    read(
      () => api.get<{ templates: Template[] }>('/api/mail/templates').then((r) => r.templates),
      (here) => here.settings.templates()
    ),
  create: (form: Omit<Template, 'id'>): Promise<Template> =>
    change(
      () => api.post<{ template: Template }>('/api/mail/templates', form).then((r) => r.template),
      (here) => here.settings.addTemplate(form)
    ),
  update: (id: number, form: Omit<Template, 'id'>): Promise<Template> =>
    change(
      () =>
        api.put<{ template: Template }>(`/api/mail/templates/${id}`, form).then((r) => r.template),
      (here) => here.settings.changeTemplate(id, form)
    ),
  remove: (id: number): Promise<void> =>
    change(
      () => api.delete(`/api/mail/templates/${id}`),
      (here) => here.settings.removeTemplate(id)
    ),
}

/* ----------------------------- Trusted senders ----------------------------- */

export const trustedSenders = {
  list: (): Promise<string[]> =>
    read(
      () => api.get<{ senders: string[] }>('/api/mail/trusted-senders').then((r) => r.senders),
      (here) => here.settings.trustedSenders()
    ),
  add: async (address: string) => {
    // At once for the message on screen, wherever they're kept.
    if (privateMail.here) await inPrivate((here) => here.settings.trust(address))
    if (inVault()) return scheduleMirror()
    await settled(api.post('/api/mail/trusted-senders', { address })).finally(forgetTrustedSenders)
  },
  remove: async (address: string) => {
    if (privateMail.here) await inPrivate((here) => here.settings.distrust(address))
    if (inVault()) return scheduleMirror()
    const path = `/api/mail/trusted-senders?address=${encodeURIComponent(address)}`
    await settled(api.delete(path)).finally(forgetTrustedSenders)
  },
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

/** How an account signs in: its own servers and password, OAuth, Yahoo's app password, or Proton Mail Bridge. */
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
  /** Only its owner's devices sign in to it, and its mail is in their vault. */
  private?: boolean
  keepCount: number | null
  /** Messages kept now, and the oldest one's date (null when not counted). */
  kept: number | null
  oldestKept: string | null
  /** Older mail is still coming in, newest first. */
  backfilling: boolean
  /** Proton: how far Bridge is with getting the whole mailbox (null: done). */
  bringingIn?: { percent: number; minutesLeft: number | null } | null
}

/**
 * Where a new account goes: the Chatter server; this computer only; or this
 * person's own devices, which share its mail through a vault the server can't
 * read (lib/device_mail.ts).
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

/** What a mailbox is called and how it's shown: the same wherever it's kept. */
function aboutMailbox(account: MailAccount) {
  const { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount } = account
  return { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount }
}

const providerOf = (how: SignIn) => {
  if ('provider' in how) return how.provider
  return isYahooServer(how.access.incoming.host) ? 'yahoo' : 'imap'
}

/** Private mailboxes, as the vault has them and this device sees them. */
function privateAccounts(): MailAccount[] {
  const boxes = privateMail.here?.settings.mailboxes() ?? []
  return boxes.map(({ servers, name: _name, createdAt: _createdAt, ...box }) => ({
    ...box,
    private: true,
    imapHost: servers?.incoming.host ?? null,
    imapPort: servers?.incoming.port ?? null,
    imapSecure: servers?.incoming.secure ?? true,
    imapUsername: servers?.user ?? null,
    hasImapPassword: false,
    smtpHost: servers?.outgoing.host ?? null,
    smtpPort: servers?.outgoing.port ?? null,
    smtpSecure: servers?.outgoing.secure ?? true,
    smtpUsername: null,
    hasSmtpPassword: false,
    canFetch: signedInHere(box.id),
    canSend: true,
    lastSyncedAt: null,
    lastSyncError: problemHere(box.id),
    protonAddresses: null,
  }))
}

const sameAddress = (a: string | null | undefined, b: string | null | undefined) =>
  a?.trim().toLowerCase() === b?.trim().toLowerCase()

export const accounts = {
  /** From everywhere (this computer's have negative ids and `local`). */
  list: async (): Promise<MailAccount[]> => {
    const [server, here, own] = await everywhere(
      { accounts: [] as MailAccount[] },
      () => api.get<{ accounts: MailAccount[] }>('/api/mail/accounts'),
      () => local.get<{ accounts: MailAccount[] }>('/api/mail/accounts'),
      () => privateAccounts()
    )
    return [...(own ?? []), ...server.accounts, ...(here?.accounts ?? [])]
  },
  create: async (form: MailAccountForm, home: AccountHome = 'server') => {
    if (home === 'server') serverMail.keeps = true
    const reply = await at(home).post<{ account: MailAccount }>('/api/mail/accounts', {
      ...form,
      ...promised(home),
    })
    return reply.account
  },

  /**
   * An existing mailbox, Private from now on. This device signs in first; only
   * then does the server let go of its own sign-in and its copies of the mail
   * (or the computer of its own). It comes in again from the mail server. What
   * was still being written comes along. False if the person closed the sign-in.
   */
  makePrivate: async (account: MailAccount, typed: TypedServers) => {
    const { id, emailAddress, provider } = account
    const how: SignIn =
      provider === 'google' || provider === 'microsoft'
        ? { provider, address: emailAddress }
        : provider === 'yahoo'
          ? { access: yahooAccess(emailAddress, typed.password) }
          : { access: accessOf(account, typed) }
    const waiting = await mail.list('scheduled', { account: id })
    if (waiting.total) {
      throw new Error('Mail is scheduled to go from this mailbox. Send it or cancel it first.')
    }
    const made = await accounts.addHere(how, { ...aboutMailbox(account), emailAddress }, id)
    if (made === null) return false
    for (;;) {
      const { messages } = await mail.list('drafts', { account: id })
      if (!messages.length) break
      for (const draft of messages) {
        const { to, cc, bcc, subject, editHtml, textBody } = await mail.show(draft.id)
        await moveDraft(draft.id, 'vault', {
          from: made,
          to: formatAddressList(to),
          cc: formatAddressList(cc),
          bcc: formatAddressList(bcc),
          subject,
          html: editHtml ?? textToComposedHtml(textBody),
        })
      }
    }
    await renumberAccount(id, made)
    const path = (n: number) => `/api/mail/accounts/${n}?copies=true`
    await on(id, 'DELETE', path)
    return true
  },

  /**
   * And back: the server signs in, and fetches and sends from now on. The
   * vault's copy goes once it has the mailbox (settleHome).
   */
  makeAlwaysOn: async (account: MailAccount, typed: TypedServers) => {
    const { id, emailAddress, provider } = account
    await inPrivate((here) => here.settings.leave(id, true))
    await flushPrivateMail()
    try {
      if (provider === 'yahoo' && appState.mail?.providers?.yahoo !== 'oauth') {
        await accounts.yahooSignIn(emailAddress, typed.password)
      } else if (isOAuthProvider(provider)) {
        const result = await accounts.connect(provider, 'server')
        // On the website the page is gone by now, and the next one finishes this.
        if (result === null || result === 'opened') return result !== null
      } else {
        const { incoming, outgoing } = accessOf(account, typed)
        const user = typed.user.trim() || null
        await accounts.create({
          ...{ ...aboutMailbox(account), emailAddress },
          ...{ imapHost: incoming.host, imapPort: incoming.port, imapSecure: incoming.secure },
          ...{ imapUsername: user, imapPassword: typed.password },
          ...{ smtpHost: outgoing.host, smtpPort: outgoing.port, smtpSecure: outgoing.secure },
          ...{ smtpUsername: user, smtpPassword: typed.password },
        })
      }
      return true
    } catch (error) {
      await inPrivate((here) => here.settings.leave(id, false))
      throw error
    }
  },

  update: async (id: number, form: MailAccountForm): Promise<MailAccount> => {
    if (!isVaultNumber(id)) {
      const reply = await on<{ account: MailAccount }>(
        id,
        'PUT',
        (n) => `/api/mail/accounts/${n}`,
        form
      )
      // One default, wherever it is.
      if (form.isDefault && privateMail.here) {
        await inPrivate((here) => here.settings.onlyDefault(null))
      }
      return reply.account
    }
    const { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount } = form
    await inPrivate((here) =>
      here.settings.changeMailbox(id, {
        ...{ displayName, signature, isDefault, inUnifiedInbox, notify },
        ...(keepCount !== undefined && { keepCount }),
      })
    )
    return privateAccounts().find((one) => one.id === id)!
  },
  remove: async (id: number) => {
    if (!isVaultNumber(id)) return void (await on(id, 'DELETE', (n) => `/api/mail/accounts/${n}`))
    await disconnectHere(id)
    await inPrivate((here) => here.settings.removeMailbox(id))
  },
  sync: async (id: number): Promise<{ fetched: number }> => {
    if (!isVaultNumber(id)) return on(id, 'POST', (n) => `/api/mail/accounts/${n}/sync`, {})
    if (!signedInHere(id)) throw new Error('This device isn’t signed in to that mailbox.')
    const { fetched, problem } = await syncHere(id)
    if (problem) throw new Error(sentence(problem))
    return { fetched }
  },

  /** Signs in on this device to a mailbox that's Private already. False: the person closed the page. */
  signInHere: async (account: { id: number; emailAddress: string | null }, how: SignIn) => {
    const { id: number, emailAddress } = account
    const id = await connectHere(
      how,
      (address) => {
        if (address && !sameAddress(address, emailAddress)) {
          throw new Error(`That’s ${address}. Sign in as ${emailAddress}.`)
        }
        return number
      },
      { kind: 'again', account: { id: number, emailAddress } }
    )
    return id !== null
  },

  /**
   * Signs in to a mailbox on this device, and adds it. The server hears
   * nothing of it. One that's Private already is signed in to here. Answers
   * with its number, or null if the person closed the provider's page.
   * `instead`: it takes the place of this one (makePrivate, which can't be
   * picked up again after the website's tab has been to the provider's page).
   */
  addHere: (
    how: SignIn,
    form: Partial<MailAccountForm> = {},
    instead?: number
  ): Promise<number | null> =>
    connectHere(
      how,
      (signedIn) => {
        const address = signedIn ?? form.emailAddress ?? ''
        if (instead && signedIn && !sameAddress(signedIn, form.emailAddress)) {
          throw new Error(`That’s ${signedIn}. Sign in as ${form.emailAddress}.`)
        }
        const all = appState.mail?.accounts ?? []
        const same = all.find((one) => one.id !== instead && sameAddress(one.emailAddress, address))
        if (same && isVaultNumber(same.id)) return same.id
        if (same) {
          throw new Error('That mailbox is in Chatter already. Open it to make it Private.')
        }
        const { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount } = form
        const about = { displayName, signature, isDefault, inUnifiedInbox, notify, keepCount }
        const access = 'access' in how ? how.access : null
        const servers = access && {
          incoming: access.incoming,
          outgoing: access.outgoing,
          user: access.login.user,
        }
        const given = Object.fromEntries(
          Object.entries(about).filter(([, one]) => one !== undefined)
        )
        return inPrivate((here) =>
          here.settings.addMailbox(address, providerOf(how), { ...given, servers })
        )
      },
      instead === undefined ? { kind: 'add', form: { ...form } } : undefined
    ),

  /** Gmail, Microsoft 365 and Yahoo: the address to open in a browser to connect. */
  oauthStart: (
    provider: OAuthProvider,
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
    home: AccountHome = 'server',
    /** Only signs in again, to a mailbox that's Always on already. */
    again = false
  ): Promise<MailAccount | 'opened' | null> => {
    const client = clientKind()
    if (home === 'server') serverMail.keeps = true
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

  /**
   * Yahoo Mail with an app password made there: checked at Yahoo, then added
   * (or updated). Not the server's: this device signs in, and it's Private.
   */
  yahooSignIn: async (
    emailAddress: string,
    password: string,
    home: AccountHome = 'server',
    /** Only signs in again, to a mailbox that's there already. */
    again: MailAccount | null = null
  ): Promise<MailAccount | number | null> => {
    if (home !== 'device') {
      if (home === 'server') serverMail.keeps = true
      const reply = await at(home).post<{ account: MailAccount }>('/api/mail/yahoo/sign-in', {
        ...{ emailAddress, password },
        ...(!again && promised(home)),
      })
      return reply.account
    }
    const wrong = notYahoo(emailAddress)
    if (wrong) throw new Error(wrong)
    const how = { access: yahooAccess(emailAddress, password) }
    if (again && !sameAddress(emailAddress, again.emailAddress)) {
      throw new Error(`That’s ${emailAddress}. Sign in as ${again.emailAddress}.`)
    }
    try {
      if (!again) return await accounts.addHere(how, { emailAddress })
      return (await accounts.signInHere(again, how)) ? again.id : null
    } catch (error) {
      // Said of any mail server (mailProblem). Yahoo's needs saying more plainly.
      if (/accept the user name or password/.test((error as Error).message)) {
        throw new Error(NOT_ACCEPTED)
      }
      throw error
    }
  },

  /**
   * Gmail with an app password made there (gmail_sign_in.vue), when Google's
   * own sign-in doesn't work: checked at Google, then added (or updated) as
   * an IMAP mailbox at Gmail's servers. `again`: a Gmail one already here.
   */
  gmailSignIn: async (
    emailAddress: string,
    password: string,
    home: AccountHome = 'server',
    again: MailAccount | null = null
  ): Promise<MailAccount | number | null> => {
    if (again && !sameAddress(emailAddress, again.emailAddress)) {
      throw new Error(`That’s ${emailAddress}. Sign in as ${again.emailAddress}.`)
    }
    if (home !== 'device') {
      if (home === 'server') serverMail.keeps = true
      const reply = await at(home).post<{ account: MailAccount }>('/api/mail/gmail/sign-in', {
        ...{ emailAddress, password },
        ...(!again && promised(home)),
      })
      return reply.account
    }
    const wrong = notGmail(emailAddress)
    if (wrong) throw new Error(wrong)
    const how = { access: gmailAccess(emailAddress, password) }
    try {
      if (!again) return await accounts.addHere(how, { emailAddress })
      return (await accounts.signInHere(again, how)) ? again.id : null
    } catch (error) {
      // Said of any mail server (mailProblem). Google's needs saying more plainly.
      if (/accept the user name or password/.test((error as Error).message)) {
        throw new Error(GMAIL_NOT_ACCEPTED)
      }
      throw error
    }
  },

  /**
   * Proton Mail, signed in to a step at a time through Proton Mail Bridge on
   * the server (proton_sign_in.vue). `again`: to one that's here already.
   */
  protonSignIn: (username: string, password: string, again = false) =>
    api.post<ProtonStep>('/api/mail/proton-mail/sign-in', {
      username,
      password,
      ...(again ? { alwaysOn: true } : promised('server')),
    }),
  protonContinue: (loginId: string, input: ProtonContinue) =>
    api.post<ProtonStep>(`/api/mail/proton-mail/sign-in/${encodeURIComponent(loginId)}`, input),
  protonCancel: (loginId: string) =>
    api.delete(`/api/mail/proton-mail/sign-in/${encodeURIComponent(loginId)}`),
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

async function previewOpened(form: RuleForm): Promise<Preview> {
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

async function runOpened(id: number) {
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

/** A rule that puts someone's mail in Junk, before any other. As the server makes them. */
async function blockSender(address: string, name = `Block ${address}`) {
  const rule = await rules.create({
    name: name.slice(0, 100),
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
  return { id: rule.id, name: rule.name }
}

export const rules = {
  list: (): Promise<Rule[]> =>
    read(
      () => api.get<{ rules: Rule[] }>('/api/mail/rules').then((r) => r.rules),
      (here) => here.settings.rules()
    ),
  create: (form: RuleForm): Promise<Rule> =>
    change(
      () => api.post<{ rule: Rule }>('/api/mail/rules', form).then((r) => r.rule),
      (here) => here.settings.addRule(form)
    ),
  update: (id: number, form: RuleForm): Promise<Rule> =>
    change(
      () => api.put<{ rule: Rule }>(`/api/mail/rules/${id}`, form).then((r) => r.rule),
      (here) => here.settings.changeRule(id, form)
    ),
  remove: (id: number): Promise<void> =>
    change(
      () => api.delete(`/api/mail/rules/${id}`),
      (here) => here.settings.removeRule(id)
    ),
  reorder: (ids: number[]): Promise<Rule[]> =>
    change(
      () => api.post<{ rules: Rule[] }>('/api/mail/rules/reorder', { ids }).then((r) => r.rules),
      (here) => here.settings.orderRules(ids)
    ),
  /** What it would match, everywhere. */
  preview: async (form: RuleForm): Promise<Preview> => {
    const none: Preview = { checked: 0, error: null, matches: [] }
    const [server, here, own] = await everywhere<Preview>(
      none,
      () =>
        mailLock.value === 'off'
          ? api.post<Preview>('/api/mail/rules/preview', form)
          : previewOpened(form),
      () => local.post<Preview>('/api/mail/rules/preview', conditionsHere(form)),
      (vault) => vault.settings.previewRule(form)
    )
    const parts = [server, here ?? none, own ?? none]
    return {
      checked: parts.reduce((sum, { checked }) => sum + checked, 0),
      error: parts.find(({ error }) => error)?.error ?? null,
      matches: parts.flatMap(({ matches }) => matches).sort((a, b) => b.date.localeCompare(a.date)),
    }
  },
  /** Runs on all the mail there is, wherever it is (the copies have the same id). */
  run: async (id: number) => {
    if (mirrorTimer) await mirrorSettings()
    type Run = { checked: number; changed: number }
    const none: Run = { checked: 0, changed: 0 }
    const parts = await everywhere<Run>(
      none,
      () => (mailLock.value === 'off' ? api.post<Run>(`/api/mail/rules/${id}/run`) : runOpened(id)),
      () => local.post<Run>(`/api/mail/rules/${id}/run`),
      (vault) => vault.settings.runRule(id)
    )
    return {
      checked: parts.reduce((sum, part) => sum + (part?.checked ?? 0), 0),
      changed: parts.reduce((sum, part) => sum + (part?.changed ?? 0), 0),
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

/* ------------------------ What Private mail needs of the app ----------------------- */

const otherAccounts = () => (appState.mail?.accounts ?? []).filter(({ id }) => !isVaultNumber(id))

Object.assign(around, {
  senders: () => [...privateAccounts(), ...otherAccounts()],
  otherAddresses: () => otherAccounts().flatMap(({ emailAddress }) => emailAddress ?? []),
  /** The server fetches them, so the sender doesn't see this device. */
  remoteImages: picturesOf,
  ...(answersHere && { ask: answersHere }),
})
