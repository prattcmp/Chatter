import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import MailAccount from '#models/mail/mail_account'
import Message from '#models/mail/message'
import MailSyncService from '#services/mail/mail_sync_service'
import { mailAccountValidator } from '#validators/mail/message'

export function accountJson(account: MailAccount) {
  return {
    id: account.id,
    label: account.label,
    emailAddress: account.emailAddress,
    displayName: account.displayName,
    signature: account.signature,
    isDefault: account.isDefault,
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
    lastSyncError: account.lastSyncError,
  }
}

/**
 * Mail accounts kept in sync through this server: each an address to send
 * as (SMTP) and a mailbox to sync with (IMAP). Passwords are write-only:
 * the app only learns whether one is saved.
 */
export default class MailAccountsController {
  async index({ auth }: HttpContext) {
    const accounts = await MailAccount.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('isDefault', 'desc')
      .orderBy('id')
    return { accounts: accounts.map(accountJson) }
  }

  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const account = new MailAccount()
    account.userId = user.id
    await this.fill(account, request)
    return response.created({ account: accountJson(account) })
  }

  async update({ auth, params, request }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
    await this.fill(account, request)
    return { account: accountJson(account) }
  }

  /** The account goes; its messages stay here. */
  async destroy({ auth, params }: HttpContext) {
    const account = await this.find(auth.getUserOrFail().id, params.id)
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
    const { imapPassword, smtpPassword, isDefault, ...rest } = input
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
    // The IMAP and SMTP logins default to the address.
    if (account.imapHost && !account.imapUsername) account.imapUsername = account.emailAddress
    if (account.smtpHost && !account.smtpUsername) account.smtpUsername = account.emailAddress
    if (imapPassword) account.imapPassword = imapPassword
    if (smtpPassword) account.smtpPassword = smtpPassword
    if (!account.imapHost) account.imapPassword = null
    if (!account.smtpHost) account.smtpPassword = null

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
