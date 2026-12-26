import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/mail/scheduler'
import MailSealing, { NOT_CHOSEN, NOT_ENCRYPTED } from '#services/mail/mail_sealing'
import CourierService from '#services/mail/courier_service'
import LocalMailMode from '#services/local_mail_mode'
import SealedOutbox from '#services/mail/sealed_outbox'
import MailSyncService from '#services/mail/mail_sync_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import { mailAccountValidator } from '#validators/mail/message'

/** How far an account's mail has come in (counted for Settings; see MailSyncService). */
export type AccountProgress = { kept: number; oldestKept: string | null }

export function accountJson(account: MailAccount, progress?: AccountProgress) {
  const proton = account.provider === 'proton' ? ProtonBridgeService.status(account) : null
  return {
    id: account.id,
    provider: account.provider,
    /** "devices": only its owner's devices can fetch and send its mail. */
    fetchedBy: account.fetchedBy ?? 'server',
    /** Always on only until then, for its vacation reply. */
    privateAgainAt: account.privateAgainAt?.toISO() ?? null,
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
    backfilling: MailSyncService.backfilling(account.id),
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
 * accounts are made by OAuth (MailOAuthController), Proton ones by signing
 * in to the bridge (ProtonController).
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
    if (
      request.input('fetchedBy') !== 'devices' &&
      MailSealing.mustChoose(request.input('alwaysOn'))
    ) {
      return response.conflict(NOT_CHOSEN)
    }
    const promised = request.input('encrypted') || request.input('fetchedBy') === 'devices'
    if (promised && !(await MailSealing.on(user.id))) {
      return response.conflict(NOT_ENCRYPTED)
    }
    const account = new MailAccount()
    account.userId = user.id
    await this.fill(account, request)
    return response.created({ account: accountJson(account) })
  }

  async update({ auth, params, request, response }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    const goes = request.input('fetchedBy')
    if (goes && (goes === 'devices') !== account.byDevices) {
      // Whoever was to send it couldn't any more: the server never has a
      // Private mailbox's mail, and lets go of the sign-in of an Always on one.
      if (await SealedOutbox.holds(account.id)) {
        const error = 'Mail is scheduled to go from this mailbox. Send it or cancel it first.'
        return response.conflict({ error })
      }
    }
    if (goes === 'devices' && !account.byDevices) {
      if (account.provider === 'proton') {
        return response.unprocessableEntity({
          error: 'Proton Mail can’t be fetched by your devices.',
        })
      }
      if (!(await MailSealing.on(account.userId))) return response.conflict(NOT_ENCRYPTED)
      // It may be in the middle of a sync, with the sign-in that's about to go.
      await MailSyncService.settled(account.id)
      await account.refresh()
    }
    const wasPrivate = account.byDevices
    const keptBefore = account.keepCount
    await this.fill(account, request)
    if (wasPrivate && !account.byDevices) await CourierService.handBack(account.id)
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
  async destroy({ auth, params, request }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    // On its owner's own computer, going Private: the devices fetch its mail
    // again from its mail server, so the copies here would show it twice.
    if (LocalMailMode.enabled && request.input('copies') === 'true') {
      await Message.query().where('mailAccountId', account.id).whereNotNull('imapUid').delete()
    }
    await ProtonBridgeService.removeFor(account)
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

  /** Syncs every account (the Inbox's refresh button). */
  async syncAll({ auth, response }: HttpContext) {
    const result = await MailSyncService.syncUser(auth.getUserOrFail().id)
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
    }
  }

  private async fill(account: MailAccount, request: HttpContext['request']) {
    const input = await request.validateUsing(mailAccountValidator)
    if (input.fetchedBy === 'devices' && !account.byDevices) {
      account.merge(CourierService.PRIVATE)
      if (!account.$isPersisted) {
        account.emailAddress = input.emailAddress
        account.provider = input.provider ?? 'imap'
      }
    }
    if (input.fetchedBy === 'server' && account.byDevices && account.provider === 'imap') {
      account.fetchedBy = 'server'
      const until = input.privateAgainAt ? DateTime.fromISO(input.privateAgainAt) : null
      account.privateAgainAt = until?.isValid ? until : null
    }
    if (account.byDevices || (account.$isPersisted && account.provider !== 'imap')) {
      // Its devices know the servers and the sign-in, or (Gmail, Microsoft 365
      // and Proton) they're the provider's.
      if (input.displayName !== undefined) account.displayName = input.displayName ?? null
      if (input.signature !== undefined) account.signature = input.signature ?? null
      if (input.keepCount !== undefined) account.keepCount = input.keepCount ?? null
      if (input.inUnifiedInbox !== undefined) account.inUnifiedInbox = input.inUnifiedInbox
      if (input.notify !== undefined) account.notify = input.notify
      return this.saveWithDefault(account, input.isDefault)
    }

    const { imapPassword, smtpPassword, isDefault, privateAgainAt: until, ...rest } = input
    // Dealt with already, or not something an account keeps.
    void until
    delete rest.encrypted
    delete rest.fetchedBy
    delete rest.provider
    // A different server or login starts syncing over.
    if (
      account.$isPersisted &&
      // Its devices had it until now: this server goes on from where they were.
      account.imapHost &&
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
