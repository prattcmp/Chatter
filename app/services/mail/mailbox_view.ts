import db from '@adonisjs/lucid/services/db'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import { FOLDERS, type Folder } from '#shared/mail/folders'
import Attachment from '#models/mail/attachment'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import TrustedSender from '#models/mail/trusted_sender'
import { withLabelIds } from '#services/mail/labels'
import config from '@adonisjs/core/services/config'
import LocalAi from '#services/mail/local_ai'
import MailOAuthService from '#services/mail/mail_oauth_service'
import MailQuota from '#services/mail/mail_quota'
import MailSyncService from '#services/mail/mail_sync_service'
import { remoteImageUrls } from '#shared/mail/message_html'
import { fullMessage, listItem } from '#services/mail/message_presenter'
import MailSealing from '#services/mail/mail_sealing'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'
import { fetchRemoteImages } from '#services/mail/remote_images'

/**
 * What the Email tab starts with: your accounts, which kinds of account
 * this server can add, and whether rules can ask a local AI model.
 */
export async function mailState(userId: number) {
  const accounts = await MailAccount.query()
    .where('userId', userId)
    .orderBy('isDefault', 'desc')
    .orderBy('id')
  const oauth = MailOAuthService.enabled()
  const limit = MailQuota.limit
  return {
    mail: {
      canFetch: accounts.some((account) => account.canFetch),
      accounts: accounts.map((account) => ({
        id: account.id,
        provider: account.provider,
        label: account.label,
        emailAddress: account.emailAddress,
        displayName: account.displayName,
        signature: account.signature,
        isDefault: account.isDefault,
        inUnifiedInbox: account.inUnifiedInbox,
        notify: account.notify,
        canFetch: account.canFetch,
        canSend: account.canSend,
        lastSyncError: account.lastSyncError,
        /** Older mail still coming in (the Inbox refreshes while it does). */
        backfilling: MailSyncService.comingIn(account),
      })),
      providers: {
        google: oauth.includes('google'),
        /** Always: by Google's sign-in where this server has an app, and an app password either way (`google` stays a boolean for older apps). */
        gmail: oauth.includes('google') ? 'oauth' : 'password',
        microsoft: oauth.includes('microsoft'),
        /** Always: by Yahoo's sign-in where this server has an approved app, else an app password. */
        yahoo: oauth.includes('yahoo') ? 'oauth' : 'password',
        proton: ProtonBridgeService.enabled,
        /** Through Proton Mail Bridge on this server (`proton`: the older, built-in one). */
        protonMail: ProtonMail.enabled,
        protonMailApps: ProtonBridgeService.publicEndpoints() !== null,
      },
      /** For Private mailboxes on the website: its client ids, which are no secret, and whether it reaches other providers. */
      website: config.get<{ google: string | null; microsoft: string | null; imap: boolean }>(
        'email.website'
      ),
      /** Whether this server has any mail of theirs. Without, their settings are in their vault. */
      keepsMail: await keepsMail(userId),
      /** Synced mail kept here, against the cap (null: no cap, the desktop app's engine). */
      storage: {
        used: await MailQuota.used(userId),
        limit: limit === Number.POSITIVE_INFINITY ? null : limit,
      },
      /** Whether its mail is kept so that only its owner's devices can read it. */
      encryption: await MailSealing.status(userId),
    },
    ai: { enabled: LocalAi.enabled(), downloadsAllowed: LocalAi.downloadsAllowed() },
  }
}

/** Whether it fetches a mailbox of someone's, or has any of their mail. */
export async function keepsMail(userId: number) {
  const has = (table: string) => db.from(table).where('user_id', userId).select('id').first()
  return Boolean((await has('mail_accounts')) ?? (await has('mail_messages')))
}

/** The mail accounts with one of their switches off. */
async function accountsWithout(userId: number, which: 'inUnifiedInbox' | 'notify') {
  const accounts = await MailAccount.query().where('userId', userId).where(which, false)
  return accounts.map((account) => account.id)
}

/**
 * Limits queries to the unified Inbox: every mailbox's, except those left out
 * of it in Settings → Email → Accounts. Whatever lists, counts or changes
 * "the Inbox" goes through this, so they all agree. With 'notify' instead,
 * the Inbox of every mailbox that notifies, in the unified one or not.
 */
export async function inboxOnly(userId: number, which: 'inUnifiedInbox' | 'notify') {
  const leftOut = await accountsWithout(userId, which)
  return <Q extends ModelQueryBuilderContract<typeof Message>>(query: Q): Q => {
    query.where('userId', userId).where('folder', 'inbox')
    // Mail of no account (one that was removed) is always in.
    if (leftOut.length) {
      query.where((kept) => {
        kept.whereNull('mailAccountId').orWhereNotIn('mailAccountId', leftOut)
      })
    }
    return query
  }
}

type Counts = { total: number; unread: number }

/**
 * Unread counts for the sidebar (Drafts counts everything in it): each
 * folder's, and each mailbox's own Inbox by account id. The Inbox folder's
 * is the unified one's.
 */
export async function folderCounts(userId: number) {
  const leftOut = await accountsWithout(userId, 'inUnifiedInbox')
  const rows: {
    folder: Folder
    mail_account_id: number | null
    total: number | string
    unread: number | string
  }[] = await db
    .from('mail_messages')
    .where('user_id', userId)
    .groupBy('folder', 'mail_account_id')
    .select('folder', 'mail_account_id')
    .count('* as total')
    .select(db.raw('sum(case when is_read then 0 else 1 end) as unread'))
  const none = (): Counts => ({ total: 0, unread: 0 })
  const folders: Record<string, Counts> = Object.fromEntries(FOLDERS.map((f) => [f, none()]))
  const mailboxes: Record<number, Counts> = {}
  for (const row of rows) {
    const total = Number(row.total)
    const unread = Number(row.unread ?? 0)
    const account = row.mail_account_id
    if (row.folder === 'inbox' && account) {
      mailboxes[account] = { total, unread }
      if (leftOut.includes(account)) continue
    }
    const folder = (folders[row.folder] ??= none())
    folder.total += total
    folder.unread += unread
  }
  return { folders, mailboxes }
}

/** A page of messages as the list shows them. */
export async function listPage(
  query: ModelQueryBuilderContract<typeof Message>,
  page: number,
  perPage: number
) {
  const result = await query.withCount('attachments').paginate(page, perPage)
  const listed = await withLabelIds(result.all())
  return {
    listed,
    page: {
      messages: listed.map(listItem),
      page: result.currentPage,
      hasMore: result.hasMorePages,
      total: result.total,
    },
  }
}

/**
 * A message's files, for the app: without what's in them when they're kept
 * encrypted (each is fetched as it's needed, and opened there).
 */
export async function loadFiles(message: Message) {
  if (!message.sealKey) return message.load('attachments')
  const files = await Attachment.query()
    .where('messageId', message.id)
    .select('id', 'messageId', 'size', 'sealKey', 'sealSalt', 'sealedMeta')
    .orderBy('id')
  message.$setRelated('attachments', files as never)
}

/**
 * One message with everything the reading pane shows: its conversation, what
 * filed it, and pictures from elsewhere when `images` asks for them, or
 * ('trusted') when its sender's are always shown. The caller loads its
 * attachments. One kept encrypted comes as it's kept: whether its sender is
 * trusted, and its pictures, are then the app's to see to.
 */
export async function wholeMessage(message: Message, images: 'always' | 'trusted' | 'never') {
  await withLabelIds([message])
  // The rest of the conversation, oldest first, and what filed it.
  const thread = message.threadKey
    ? await Message.query()
        .where('userId', message.userId)
        .where('threadKey', message.threadKey)
        .whereNot('id', message.id)
        .whereNot('folder', 'drafts')
        .withCount('attachments')
        .orderBy('date', 'asc')
        .limit(50)
    : []
  await withLabelIds(thread)
  const rule = message.filteredByRuleId ? await Rule.find(message.filteredByRuleId) : null
  const account = message.mailAccountId ? await MailAccount.find(message.mailAccountId) : null

  const trusted =
    !message.sealKey && message.fromAddress
      ? Boolean(
          await TrustedSender.query()
            .where('userId', message.userId)
            .where('address', message.fromAddress.toLowerCase())
            .first()
        )
      : false
  let remoteImages: Map<string, string> | undefined
  if (
    !message.sealKey &&
    message.htmlBody &&
    !message.isDraft &&
    (images === 'always' || (images === 'trusted' && trusted))
  ) {
    remoteImages = await fetchRemoteImages(remoteImageUrls(message.htmlBody))
  }
  return {
    ...fullMessage(message, { remoteImages }),
    senderTrusted: trusted,
    thread: thread.map(listItem),
    filteredBy: rule && rule.userId === message.userId ? { id: rule.id, name: rule.name } : null,
    account: account ? { id: account.id, label: account.label } : null,
  }
}
