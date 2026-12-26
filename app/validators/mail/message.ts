import vine from '@vinejs/vine'
import { FOLDERS, MOVE_TARGETS } from '#shared/mail/folders'
import { FLAG_COLORS } from '#shared/mail/flags'

/** Recipients are typed as text ("Ada <ada@example.com>, bob@example.com") and parsed by the controller. */
const recipients = () => vine.string().maxLength(10_000).optional()

/** Which account it's sent from: a mail account's id, or null for none yet. */
const from = () => vine.number().positive().withoutDecimals().nullable().optional()

/** One message's key, base64url (32 bytes). */
const itemKey = () => vine.string().regex(/^[A-Za-z0-9_-]{43}$/)

/**
 * The keys to a message kept encrypted, for something only the server can do
 * with it (MailSeal.release). Older apps send none.
 */
const itemKeys = () =>
  vine
    .object({
      message: itemKey(),
      files: vine.record(itemKey()).maxLength(500).optional(),
    })
    .optional()

export const itemKeysValidator = vine.create({ keys: itemKeys() })

export const draftValidator = vine.create({
  keys: itemKeys(),
  from: from(),
  to: recipients(),
  cc: recipients(),
  bcc: recipients(),
  subject: vine.string().maxLength(998).optional(),
  body: vine.string().maxLength(1_000_000).optional(),
  /** What was written in the editor (formatted). Takes the place of body. */
  html: vine.string().maxLength(2_000_000).optional(),
})

/** Sending: now, after a few seconds to undo it, or at a time. */
export const sendValidator = vine.create({
  keys: itemKeys(),
  from: from(),
  to: recipients(),
  cc: recipients(),
  bcc: recipients(),
  subject: vine.string().maxLength(998).optional(),
  body: vine.string().maxLength(1_000_000).optional(),
  /** What was written in the editor (formatted). Takes the place of body. */
  html: vine.string().maxLength(2_000_000).optional(),
  /** An ISO 8601 time to send it at. */
  sendAt: vine.string().maxLength(40).optional(),
  /** Seconds to wait first, so it can be undone. */
  delay: vine.number().range([0, 60]).withoutDecimals().optional(),
})

export const newDraftValidator = vine.create({
  /** Those of the message in `replyTo`. */
  keys: itemKeys(),
  from: from(),
  to: recipients(),
  cc: recipients(),
  bcc: recipients(),
  subject: vine.string().maxLength(998).optional(),
  body: vine.string().maxLength(1_000_000).optional(),
  /** What was written in the editor (formatted). Takes the place of body. */
  html: vine.string().maxLength(2_000_000).optional(),
  /** Start as a reply or forward of this message. */
  replyTo: vine.number().positive().withoutDecimals().optional(),
  mode: vine.enum(['reply', 'replyAll', 'forward']).optional(),
})

export const listValidator = vine.create({
  /** A folder, or "all": every folder but Trash and Junk (for a label's messages). */
  folder: vine.enum([...FOLDERS, 'all', 'custom'] as const),
  label: vine.number().positive().withoutDecimals().optional(),
  /** With folder "custom": which of your folders. */
  customFolder: vine.number().positive().withoutDecimals().optional(),
  /** Only this mail account's messages. With "inbox", that mailbox's own Inbox. */
  account: vine.number().positive().withoutDecimals().optional(),
  /** With folder "inbox": the Inbox of every mailbox that notifies, for new-mail notifications. */
  notify: vine.boolean().optional(),
  q: vine.string().trim().maxLength(200).optional(),
  filter: vine.enum(['unread', 'starred', 'attachments']).optional(),
  page: vine.number().positive().withoutDecimals().optional(),
})

export const updateMessageValidator = vine.create({
  isRead: vine.boolean().optional(),
  isStarred: vine.boolean().optional(),
  /** Flags it in this color (null: takes the flag off). */
  flagColor: vine.enum(FLAG_COLORS).nullable().optional(),
  folder: vine.enum([...MOVE_TARGETS, 'custom'] as const).optional(),
  /** With folder "custom": which of your folders. */
  customFolderId: vine.number().positive().withoutDecimals().optional(),
})

export const bulkValidator = vine.create({
  ids: vine.array(vine.number().positive().withoutDecimals()).minLength(1).maxLength(500),
  action: vine.enum([
    'read',
    'unread',
    'star',
    'unstar',
    'move',
    'delete',
    'snooze',
    'label',
    'unlabel',
  ]),
  folder: vine.enum([...MOVE_TARGETS, 'custom'] as const).optional(),
  customFolderId: vine.number().positive().withoutDecimals().optional(),
  /** For star: the flag's color. */
  flagColor: vine.enum(FLAG_COLORS).optional(),
  /** For label and unlabel. */
  labelId: vine.number().positive().withoutDecimals().optional(),
  /** For snooze: an ISO 8601 time. */
  until: vine.string().maxLength(40).optional(),
})

export const snoozeValidator = vine.create({
  /** An ISO 8601 time. */
  until: vine.string().maxLength(40),
})

export const muteValidator = vine.create({
  muted: vine.boolean(),
})

export const showValidator = vine.create({
  /** Show pictures from elsewhere this time. */
  images: vine.boolean().optional(),
  /** Not opened by the person: it stays unread. */
  peek: vine.boolean().optional(),
})

export const folderValidator = vine.create({
  folder: vine.enum(FOLDERS),
  /** Only this mail account's messages. */
  account: vine.number().positive().withoutDecimals().optional(),
})

export const templateValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(100),
  subject: vine.string().maxLength(998).optional(),
  body: vine.string().maxLength(100_000),
})

export const trustedSenderValidator = vine.create({
  address: vine.string().trim().toLowerCase().email().maxLength(254),
})

export const mailAccountValidator = vine.create({
  /** The person was told its mail is stored encrypted: refused if it wouldn't be. */
  encrypted: vine.boolean().optional(),
  /** "devices": the person's own devices fetch and send its mail, not this server. */
  fetchedBy: vine.enum(['server', 'devices'] as const).optional(),
  /** With "server", for a Private mailbox: only until then (ISO 8601), for its vacation reply. */
  privateAgainAt: vine.string().maxLength(40).optional(),
  /** With "devices": whose servers it's on, for its icon. */
  provider: vine.enum(['imap', 'google', 'microsoft'] as const).optional(),
  emailAddress: vine.string().trim().toLowerCase().email().maxLength(254),
  displayName: vine.string().trim().maxLength(100).nullable().optional(),
  signature: vine.string().maxLength(5000).nullable().optional(),
  isDefault: vine.boolean().optional(),
  inUnifiedInbox: vine.boolean().optional(),
  notify: vine.boolean().optional(),
  imapHost: vine.string().trim().maxLength(255).nullable().optional(),
  imapPort: vine.number().range([1, 65535]).withoutDecimals().nullable().optional(),
  imapSecure: vine.boolean().optional(),
  imapUsername: vine.string().trim().maxLength(255).nullable().optional(),
  /** Left out or empty: keep the saved one. */
  imapPassword: vine.string().maxLength(1000).nullable().optional(),
  smtpHost: vine.string().trim().maxLength(255).nullable().optional(),
  smtpPort: vine.number().range([1, 65535]).withoutDecimals().nullable().optional(),
  smtpSecure: vine.boolean().optional(),
  smtpUsername: vine.string().trim().maxLength(255).nullable().optional(),
  smtpPassword: vine.string().maxLength(1000).nullable().optional(),
  /** How many messages Chatter keeps for the account (null: all, within the synced-mail cap). */
  keepCount: vine.number().withoutDecimals().range([1, 10_000_000]).nullable().optional(),
})

export const ruleValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(100),
  enabled: vine.boolean().optional(),
  match: vine.enum(['all', 'any']),
  stopProcessing: vine.boolean().optional(),
  // Checked in detail by checkRule (shared/rules.ts).
  conditions: vine.array(vine.any()).maxLength(20),
  actions: vine.array(vine.any()).maxLength(20),
})

export const reorderValidator = vine.create({
  ids: vine.array(vine.number().positive().withoutDecimals()).maxLength(500),
})

export const aiTryValidator = vine.create({
  keys: itemKeys(),
  question: vine.string().trim().minLength(1).maxLength(500),
  messageId: vine.number().positive().withoutDecimals(),
})

/** Messages in the Inbox a device found a rule matches. */
export const applyRuleValidator = vine.create({
  ids: vine.array(vine.number().positive().withoutDecimals()).maxLength(1000),
})

/** What the local AI on the person's computer found about a message that waited for it. */
export const settleRulesValidator = vine.create({
  checked: vine.array(vine.number().positive().withoutDecimals()).maxLength(500),
  matched: vine.array(vine.number().positive().withoutDecimals()).maxLength(500),
})

/** A question about an email that's only on the device asking (the desktop app's engine). */
export const aiAskValidator = vine.create({
  question: vine.string().trim().minLength(1).maxLength(500),
  // Empty text comes as null.
  email: vine.object({
    from: vine.string().maxLength(10_000).nullable(),
    to: vine.string().maxLength(10_000).nullable(),
    subject: vine.string().maxLength(10_000).nullable(),
    body: vine.string().maxLength(10_000).nullable(),
  }),
})

export const imagesValidator = vine.create({
  urls: vine
    .array(
      vine
        .string()
        .maxLength(8000)
        .regex(/^https?:\/\//i)
    )
    .maxLength(60),
})

export const blockValidator = vine.create({
  /** The sender, for a message this server can't read. */
  address: vine.string().trim().toLowerCase().email().maxLength(254).optional(),
})

export const labelValidator = vine.create({
  name: vine.string().trim().minLength(1).maxLength(60),
  color: vine.enum(FLAG_COLORS),
})

export const messageLabelsValidator = vine.create({
  labelIds: vine.array(vine.number().positive().withoutDecimals()).maxLength(100),
})

export const customFolderValidator = vine.create({
  name: vine
    .string()
    .trim()
    .minLength(1)
    .maxLength(200)
    .regex(/^[^\\"*%]+$/),
})

export const vacationValidator = vine.create({
  enabled: vine.boolean(),
  startsAt: vine.string().maxLength(40).nullable().optional(),
  endsAt: vine.string().maxLength(40).nullable().optional(),
  subject: vine.string().trim().maxLength(200).nullable().optional(),
  body: vine.string().maxLength(10_000).nullable().optional(),
  contactsOnly: vine.boolean().optional(),
})

export const rsvpValidator = vine.create({
  response: vine.enum(['accepted', 'tentative', 'declined']),
})

/** An iPhone asking for its key: whether it still has the one it got. */
export const mailDeviceValidator = vine.create({
  renew: vine.boolean().optional(),
  website: vine.boolean().optional(),
})
