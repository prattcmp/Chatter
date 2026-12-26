import db from '@adonisjs/lucid/services/db'
import type { ModelQueryBuilderContract } from '@adonisjs/lucid/types/model'
import { FOLDERS, type Folder } from '#shared/mail/folders'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import TrustedSender from '#models/mail/trusted_sender'
import { withLabelIds } from '#services/mail/labels'
import LocalAi from '#services/mail/local_ai'
import MailOAuthService from '#services/mail/mail_oauth_service'
import MailQuota from '#services/mail/mail_quota'
import MailSyncService from '#services/mail/mail_sync_service'
import { remoteImageUrls } from '#services/mail/message_html'
import { fullMessage, listItem } from '#services/mail/message_presenter'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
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
        canFetch: account.canFetch,
        canSend: account.canSend,
        lastSyncError: account.lastSyncError,
        /** Older mail still coming in (the Inbox refreshes while it does). */
        backfilling: MailSyncService.backfilling(account.id),
      })),
      providers: {
        google: oauth.includes('google'),
        microsoft: oauth.includes('microsoft'),
        proton: ProtonBridgeService.enabled,
        protonMailApps: ProtonBridgeService.publicEndpoints() !== null,
      },
      /** Synced mail kept here, against the cap (null: no cap, the desktop app's engine). */
      storage: {
        used: await MailQuota.used(userId),
        limit: limit === Number.POSITIVE_INFINITY ? null : limit,
      },
    },
    ai: { enabled: LocalAi.enabled(), downloadsAllowed: LocalAi.downloadsAllowed() },
  }
}

/** Unread counts for the sidebar (Drafts counts everything in it). */
export async function folderCounts(userId: number) {
  const rows: { folder: Folder; total: number | string; unread: number | string }[] = await db
    .from('mail_messages')
    .where('user_id', userId)
    .groupBy('folder')
    .select('folder')
    .count('* as total')
    .select(db.raw('sum(case when is_read then 0 else 1 end) as unread'))
  const counts = Object.fromEntries(FOLDERS.map((folder) => [folder, { total: 0, unread: 0 }]))
  for (const row of rows) {
    counts[row.folder] = { total: Number(row.total), unread: Number(row.unread ?? 0) }
  }
  return counts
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
 * One message with everything the reading pane shows: its conversation, what
 * filed it, and pictures from elsewhere when `images` asks for them, or
 * ('trusted') when its sender's are always shown. The caller loads its
 * attachments.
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

  const trusted = message.fromAddress
    ? Boolean(
        await TrustedSender.query()
          .where('userId', message.userId)
          .where('address', message.fromAddress.toLowerCase())
          .first()
      )
    : false
  let remoteImages: Map<string, string> | undefined
  if (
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
