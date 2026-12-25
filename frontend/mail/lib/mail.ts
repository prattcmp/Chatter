/**
 * Mail as the app sees it, and the calls that change it (see start/routes.ts).
 */
import { api, request } from '~/mail/lib/http'
import type { Address } from '@shared/mail/addresses'
import type { RuleAction, RuleCondition } from '@shared/mail/rules'
import type { Folder } from '@shared/mail/folders'
import type { FlagColor } from '@shared/mail/flags'

export type MessageSummary = {
  id: number
  folder: Folder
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
  mailAccountId: number | null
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

export const mail = {
  folders: () => api.get<{ folders: FolderCounts }>('/api/mail/folders').then((r) => r.folders),

  list: (
    folder: Folder | 'all',
    options: {
      q?: string
      page?: number
      filter?: ListFilter | null
      label?: number | null
      customFolder?: number | null
    } = {}
  ) => {
    const qs = new URLSearchParams({ folder, page: String(options.page ?? 1) })
    if (options.customFolder) qs.set('customFolder', String(options.customFolder))
    if (options.label) qs.set('label', String(options.label))
    if (options.q) qs.set('q', options.q)
    if (options.filter) qs.set('filter', options.filter)
    return api.get<{ messages: MessageSummary[]; page: number; hasMore: boolean; total: number }>(
      `/api/mail/messages?${qs}`
    )
  },

  show: (id: number, options: { images?: boolean } = {}) =>
    api
      .get<{ message: FullMessage }>(
        `/api/mail/messages/${id}${options.images ? '?images=true' : ''}`
      )
      .then((r) => r.message),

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
    api
      .patch<{ message: MessageSummary }>(`/api/mail/messages/${id}`, changes)
      .then((r) => r.message),

  remove: (id: number) => api.delete<{ deleted: boolean }>(`/api/mail/messages/${id}`),

  restore: (id: number) =>
    api
      .post<{ message: MessageSummary }>(`/api/mail/messages/${id}/restore`)
      .then((r) => r.message),

  emptyTrash: () => api.delete<{ deleted: number }>('/api/mail/trash'),

  bulk: (
    ids: number[],
    action: BulkAction,
    options: {
      folder?: Folder
      until?: string
      flagColor?: FlagColor
      labelId?: number
      customFolderId?: number
    } = {}
  ) =>
    api.post<{ changed: number; deleted: number }>('/api/mail/messages/bulk', {
      ids,
      action,
      ...options,
    }),

  setLabels: (id: number, labelIds: number[]) =>
    api
      .put<{ message: MessageSummary }>(`/api/mail/messages/${id}/labels`, { labelIds })
      .then((r) => r.message),

  markAllRead: (folder: Folder) =>
    api.post<{ changed: number }>(`/api/mail/folders/${folder}/read`),

  snooze: (id: number, until: Date) =>
    api
      .post<{ message: MessageSummary }>(`/api/mail/messages/${id}/snooze`, {
        until: until.toISOString(),
      })
      .then((r) => r.message),

  unsnooze: (id: number) =>
    api
      .post<{ message: MessageSummary }>(`/api/mail/messages/${id}/unsnooze`)
      .then((r) => r.message),

  mute: (id: number, muted: boolean) =>
    api
      .post<{ message: MessageSummary }>(`/api/mail/messages/${id}/mute`, { muted })
      .then((r) => r.message),

  unsubscribe: (id: number) =>
    api.post<{ method: UnsubscribeOption['method']; done: boolean; to?: string; url?: string }>(
      `/api/mail/messages/${id}/unsubscribe`
    ),

  block: (id: number) =>
    api.post<{ rule: { id: number; name: string } | null; message?: MessageSummary }>(
      `/api/mail/messages/${id}/block`
    ),

  rsvp: (id: number, response: 'accepted' | 'tentative' | 'declined') =>
    api.post<{ response: string }>(`/api/mail/messages/${id}/rsvp`, { response }),

  cancelSend: (id: number) =>
    api
      .post<{ message: FullMessage }>(`/api/mail/messages/${id}/cancel-send`)
      .then((r) => r.message),

  contacts: (q: string) =>
    api
      .get<{ contacts: Address[] }>(`/api/mail/contacts?q=${encodeURIComponent(q)}`)
      .then((r) => r.contacts),

  createDraft: (fields: Partial<DraftFields> & { replyTo?: number; mode?: ReplyMode } = {}) =>
    api.post<{ message: FullMessage }>('/api/mail/drafts', fields).then((r) => r.message),

  saveDraft: (id: number, fields: Partial<DraftFields>) =>
    api.put<{ message: FullMessage }>(`/api/mail/drafts/${id}`, fields).then((r) => r.message),

  /** Now, after `delay` seconds (to undo), or at `sendAt`. */
  send: (id: number, fields: Partial<DraftFields> & { delay?: number; sendAt?: string }) =>
    api.post<{ message: FullMessage; scheduled?: boolean }>(`/api/mail/drafts/${id}/send`, fields),

  editAsNew: (id: number) =>
    api
      .post<{ message: FullMessage }>(`/api/mail/messages/${id}/edit-as-new`)
      .then((r) => r.message),

  attach: (draftId: number, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<{ attachment: AttachmentInfo }>(
      'POST',
      `/api/mail/drafts/${draftId}/attachments`,
      form
    ).then((r) => r.attachment)
  },

  detach: (attachmentId: number) => api.delete(`/api/mail/attachments/${attachmentId}`),

  sync: () =>
    api.post<{ fetched: number; error: string | null; configured: boolean }>('/api/mail/sync'),
}

/* ----------------------------- Folders of your own ---------------------------- */

export const customFolders = {
  list: () =>
    api.get<{ folders: CustomFolder[] }>('/api/mail/custom-folders').then((r) => r.folders),
  create: (name: string) =>
    api.post<{ folder: CustomFolder }>('/api/mail/custom-folders', { name }).then((r) => r.folder),
  rename: (id: number, name: string) =>
    api
      .put<{ folder: CustomFolder }>(`/api/mail/custom-folders/${id}`, { name })
      .then((r) => r.folder),
  remove: (id: number) => api.delete<{ moved: number }>(`/api/mail/custom-folders/${id}`),
}

/* --------------------------------- Vacation -------------------------------- */

export const vacation = {
  show: () => api.get<{ vacation: Vacation }>('/api/mail/vacation').then((r) => r.vacation),
  save: (form: Vacation) =>
    api.put<{ vacation: Vacation }>('/api/mail/vacation', form).then((r) => r.vacation),
}

/* --------------------------------- Labels --------------------------------- */

export const labels = {
  list: () => api.get<{ labels: Label[] }>('/api/mail/labels').then((r) => r.labels),
  create: (form: { name: string; color: FlagColor }) =>
    api.post<{ label: Label }>('/api/mail/labels', form).then((r) => r.label),
  update: (id: number, form: { name: string; color: FlagColor }) =>
    api.put<{ label: Label }>(`/api/mail/labels/${id}`, form).then((r) => r.label),
  remove: (id: number) => api.delete(`/api/mail/labels/${id}`),
}

/* -------------------------------- Templates ------------------------------- */

export const templates = {
  list: () => api.get<{ templates: Template[] }>('/api/mail/templates').then((r) => r.templates),
  create: (form: Omit<Template, 'id'>) =>
    api.post<{ template: Template }>('/api/mail/templates', form).then((r) => r.template),
  update: (id: number, form: Omit<Template, 'id'>) =>
    api.put<{ template: Template }>(`/api/mail/templates/${id}`, form).then((r) => r.template),
  remove: (id: number) => api.delete(`/api/mail/templates/${id}`),
}

/* ----------------------------- Trusted senders ----------------------------- */

export const trustedSenders = {
  list: () => api.get<{ senders: string[] }>('/api/mail/trusted-senders').then((r) => r.senders),
  add: (address: string) => api.post('/api/mail/trusted-senders', { address }),
  remove: (address: string) =>
    api.delete(`/api/mail/trusted-senders?address=${encodeURIComponent(address)}`),
}

/* -------------------------------- Accounts -------------------------------- */

export type MailAccountForm = {
  emailAddress: string
  displayName: string | null
  signature: string | null
  isDefault: boolean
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
}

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

export const accounts = {
  list: () => api.get<{ accounts: MailAccount[] }>('/api/mail/accounts').then((r) => r.accounts),
  create: (form: MailAccountForm) =>
    api.post<{ account: MailAccount }>('/api/mail/accounts', form).then((r) => r.account),
  update: (id: number, form: MailAccountForm) =>
    api.put<{ account: MailAccount }>(`/api/mail/accounts/${id}`, form).then((r) => r.account),
  remove: (id: number) => api.delete(`/api/mail/accounts/${id}`),
  sync: (id: number) => api.post<{ fetched: number }>(`/api/mail/accounts/${id}/sync`),

  /** Gmail and Microsoft 365: the address to open in a browser to connect. */
  oauthStart: (provider: 'google' | 'microsoft', client: 'web' | 'ios' | 'desktop') =>
    api.post<{ url: string }>(`/api/mail/oauth/${provider}/start`, { client }).then((r) => r.url),

  /** Proton Mail, signed in a step at a time through the server's bridge. */
  protonLogin: (username: string, password: string) =>
    api.post<ProtonStep>('/api/mail/proton/login', { username, password }),
  protonContinue: (loginId: string, input: ProtonContinue) =>
    api.post<ProtonStep>(`/api/mail/proton/login/${encodeURIComponent(loginId)}`, input),
  protonCancel: (loginId: string) =>
    api.delete(`/api/mail/proton/login/${encodeURIComponent(loginId)}`),
  /** How to use a Proton account's bridge from another mail app (when this server offers it). */
  mailApps: (id: number) => api.get<MailAppSettings>(`/api/mail/accounts/${id}/mail-apps`),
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

export const rules = {
  list: () => api.get<{ rules: Rule[] }>('/api/mail/rules').then((r) => r.rules),
  create: (form: RuleForm) => api.post<{ rule: Rule }>('/api/mail/rules', form).then((r) => r.rule),
  update: (id: number, form: RuleForm) =>
    api.put<{ rule: Rule }>(`/api/mail/rules/${id}`, form).then((r) => r.rule),
  remove: (id: number) => api.delete(`/api/mail/rules/${id}`),
  reorder: (ids: number[]) =>
    api.post<{ rules: Rule[] }>('/api/mail/rules/reorder', { ids }).then((r) => r.rules),
  preview: (form: RuleForm) =>
    api.post<{ checked: number; error: string | null; matches: MessageSummary[] }>(
      '/api/mail/rules/preview',
      form
    ),
  run: (id: number) => api.post<{ checked: number; changed: number }>(`/api/mail/rules/${id}/run`),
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
