import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/mail/scheduler'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import MailSyncService from '#services/mail/mail_sync_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'
import { mailAccountValidator } from '#validators/mail/message'

/** How long a request waits for the rest of a sync: well within what the app and a proxy allow. */
const REST_WAIT_MS = 25_000

/** How far an account's mail has come in (counted for Settings; see MailSyncService). */
export type AccountProgress = { kept: number; oldestKept: string | null }

export function accountJson(account: MailAccount, progress?: AccountProgress) {
  const proton = account.provider === 'proton' ? ProtonBridgeService.status(account) : null
  return {
    id: account.id,
    provider: account.provider,
    label: account.label,
    emailAddress: account.emailAddress,
    displayName: account.displayName,
    signature: account.signature,
    isDefault: account.isDefault,
    inUnifiedInbox: account.inUnifiedInbox,
    notify: account.notify,
    imapHost: account.imapHost,
    imapPort: account.imapPort,
    imapSecure: account.imapSecure,
    imapUsername: account.imapUsername,
    hasImapPassword: Boolean(account.imapPassword),
    smtpHost: account.smtpHost,
    smtpPort: account.smtpPort,
    smtpSecure: account.smtpSecure,
    smtpUsername: account.smtpUsername,
    hasSmtpPassword: Boolean(account.smtpPassword),
    canFetch: account.canFetch,
    canSend: account.canSend,
    lastSyncedAt: account.lastSyncedAt?.toISO() ?? null,
    lastSyncError: account.lastSyncError ?? proton?.error ?? null,
    /** Proton: the account's other addresses (any of them can send). */
    protonAddresses: proton?.addresses ?? null,
    /** How many messages Chatter keeps for it, across its folders (null: all, within the cap). */
    keepCount: account.keepCount ?? null,
    /** Messages kept now, and the oldest one's date (null when not counted). */
    kept: progress?.kept ?? null,
    oldestKept: progress?.oldestKept ?? null,
    /** Older mail is still coming in, newest first. */
    backfilling: MailSyncService.comingIn(account),
    /** Proton: how far Proton Mail Bridge is with getting the whole mailbox (null: done). */
    bringingIn: ProtonMail.bringingIn(account),
  }
}

/** Kept messages and the oldest one's date, for each of these accounts (one query). */
async function progressOf(accountIds: number[]) {
  const progress = new Map<number, AccountProgress>()
  if (!accountIds.length) return progress
  const rows = await db
    .from('mail_messages')
    .whereIn('mail_account_id', accountIds)
    .where('source', 'imap')
    .groupBy('mail_account_id')
    .select('mail_account_id')
    .count('* as kept')
    .min('date as oldest')
  for (const row of rows) {
    const oldest = row.oldest ? new Date(row.oldest) : null
    progress.set(Number(row.mail_account_id), {
      kept: Number(row.kept),
      oldestKept: oldest && !Number.isNaN(oldest.getTime()) ? oldest.toISOString() : null,
    })
  }
  return progress
}

/**
 * Mail accounts kept in sync through this server: each an address to send
 * as (SMTP) and a mailbox to sync with (IMAP). Passwords are write-only:
 * the app only learns whether one is saved. Gmail and Microsoft 365
 * accounts are made by OAuth (MailOAuthController), Yahoo ones by OAuth or
 * an app password (YahooController), Proton ones by signing in through
 * Proton Mail Bridge (ProtonMailController).
 */
export default class MailAccountsController {
  async index({ auth }: HttpContext) {
    const accounts = await MailAccount.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('isDefault', 'desc')
      .orderBy('id')
    const progress = await progressOf(accounts.map((a) => a.id))
    const none = { kept: 0, oldestKept: null }
    return { accounts: accounts.map((a) => accountJson(a, progress.get(a.id) ?? none)) }
  }

  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (MailSealing.mustChoose(request.input('alwaysOn'))) return response.conflict(NOT_CHOSEN)
    if (request.input('encrypted') && !(await MailSealing.on(user.id))) {
      return response.conflict(NOT_ENCRYPTED)
    }
    const account = new MailAccount()
    account.userId = user.id
    await this.fill(account, request)
    return response.created({ account: accountJson(account) })
  }

  async update({ auth, params, request }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    const keptBefore = account.keepCount
    await this.fill(account, request)
    await this.keepChanged(account, keptBefore)
    const progress = await progressOf([account.id])
    return { account: accountJson(account, progress.get(account.id)) }
  }

  /**
   * Keeping fewer: the oldest go now, from Chatter only (Settings asked
   * first). Keeping more (or all): older mail comes in, in the background.
   */
  private async keepChanged(account: MailAccount, before: number | null) {
    const now = account.keepCount
    if (now === before) return
    if (now !== null && (before === null || now < before)) {
      await MailSyncService.trimToKeep(account)
    } else if (account.canFetch) {
      MailSyncService.continueBackfill(account.id)
    }
  }

  /**
   * The account goes; its messages stay here. A Proton account is signed out
   * at Proton too. If it was left out of the unified Inbox, what was in its
   * own Inbox goes to Archive, or it would all turn up in the unified one.
   */
  async destroy({ auth, params, request, response }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    // It's Private from now on: its owner's devices have its mail, so the
    // copies here would show it twice.
    if (request.input('copies') === 'true') {
      const scheduled = await Message.query()
        .where('mailAccountId', account.id)
        .where('folder', 'scheduled')
        .first()
      if (scheduled) {
        const error = 'Mail is scheduled to go from this mailbox. Send it or cancel it first.'
        return response.conflict({ error })
      }
      // It may be in the middle of a sync, which would bring some of it back.
      await MailSyncService.settled(account.id)
      await Message.query().where('mailAccountId', account.id).whereNotNull('imapUid').delete()
    }
    await ProtonBridgeService.removeFor(account)
    await ProtonMail.removeFor(account)
    if (!account.inUnifiedInbox) {
      const archive = Message.query()
      await archive
        .where('mailAccountId', account.id)
        .where('folder', 'inbox')
        .update({ folder: 'archive', updatedAt: sqlTime(archive, DateTime.now()) })
    }
    await Message.query()
      .where('mailAccountId', account.id)
      .update({ mailAccountId: null, imapPath: null, imapUid: null })
    await account.delete()
    return { deleted: true }
  }

  /** Syncs one account now. */
  async sync({ auth, params, response }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    if (!account.canFetch) return { fetched: 0, error: null, configured: false }
    const result = await MailSyncService.sync(account)
    if (result.error) {
      return response.badGateway({
        ...result,
        error: `Couldn't sync ${account.label}: ${result.error}`,
      })
    }
    return { ...result, configured: true }
  }

  /**
   * Syncs every account (the Inbox's refresh button). With `inbox`, it answers
   * once their Inboxes are up to date, and the list that's `open` ("sent",
   * "folder-3"). `more` says the rest goes on (`syncing`).
   */
  async syncAll({ auth, request, response }: HttpContext) {
    const inbox = request.input('inbox') === true
    const open = String(request.input('open') ?? '')
    const result = await MailSyncService.syncUser(auth.getUserOrFail().id, { inbox, open })
    return this.synced(response, result)
  }

  /** The rest of a sync that's under way. `more`: it takes longer, so ask again. */
  async syncing({ auth, response }: HttpContext) {
    const result = await MailSyncService.restOf(auth.getUserOrFail().id, REST_WAIT_MS)
    return this.synced(response, result)
  }

  private synced(
    response: HttpContext['response'],
    result: Awaited<ReturnType<typeof MailSyncService.syncUser>>
  ) {
    if (result.errors.length && !result.fetched) {
      return response.badGateway({
        fetched: 0,
        error: `Couldn't sync mail: ${result.errors.join('; ')}`,
        configured: true,
      })
    }
    return {
      fetched: result.fetched,
      error: result.errors.length ? result.errors.join('; ') : null,
      configured: result.accounts > 0,
      more: result.more,
    }
  }

  private async fill(account: MailAccount, request: HttpContext['request']) {
    const input = await request.validateUsing(mailAccountValidator)
    if (account.$isPersisted && account.provider !== 'imap') {
      // Gmail, Microsoft 365, Yahoo and Proton: the servers and sign-in are the provider's.
      if (input.displayName !== undefined) account.displayName = input.displayName ?? null
      if (input.signature !== undefined) account.signature = input.signature ?? null
      if (input.keepCount !== undefined) account.keepCount = input.keepCount ?? null
      if (input.inUnifiedInbox !== undefined) account.inUnifiedInbox = input.inUnifiedInbox
      if (input.notify !== undefined) account.notify = input.notify
      return this.saveWithDefault(account, input.isDefault)
    }

    const { imapPassword, smtpPassword, isDefault, ...rest } = input
    // Dealt with already, and not something an account keeps.
    delete rest.encrypted
    // A different server or login starts syncing over.
    if (
      account.$isPersisted &&
      ((rest.imapHost !== undefined && rest.imapHost !== account.imapHost) ||
        (rest.imapUsername !== undefined && rest.imapUsername !== account.imapUsername))
    ) {
      await db.from('mail_account_folders').where('mail_account_id', account.id).delete()
    }
    // A saved password only ever goes to the server it was typed for.
    if (rest.imapHost !== undefined && rest.imapHost !== account.imapHost) {
      account.imapPassword = null
    }
    if (rest.smtpHost !== undefined && rest.smtpHost !== account.smtpHost) {
      account.smtpPassword = null
    }
    account.merge(rest)
    account.provider = 'imap'
    // The IMAP and SMTP logins default to the address.
    if (account.imapHost && !account.imapUsername) account.imapUsername = account.emailAddress
    if (account.smtpHost && !account.smtpUsername) account.smtpUsername = account.emailAddress
    if (imapPassword) account.imapPassword = imapPassword
    if (smtpPassword) account.smtpPassword = smtpPassword
    if (!account.imapHost) account.imapPassword = null
    if (!account.smtpHost) account.smtpPassword = null
    await this.saveWithDefault(account, isDefault)
  }

  /** Saves, keeping exactly one default account. */
  private async saveWithDefault(account: MailAccount, isDefault: boolean | undefined) {
    const others = await MailAccount.query()
      .where('userId', account.userId)
      .if(account.$isPersisted, (q) => q.whereNot('id', account.id))
    if (isDefault !== undefined) account.isDefault = isDefault
    if (!others.length) account.isDefault = true
    await account.save()
    if (account.isDefault) {
      await MailAccount.query()
        .where('userId', account.userId)
        .whereNot('id', account.id)
        .update({ isDefault: false })
    }
  }

  private find(userId: number, id: unknown) {
    return MailAccount.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
