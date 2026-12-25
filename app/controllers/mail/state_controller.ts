import type { HttpContext } from '@adonisjs/core/http'
import MailAccount from '#models/mail/mail_account'
import LocalAi from '#services/mail/local_ai'

/** What the Email tab starts with: your accounts, and whether rules can ask a local AI model. */
export default class StateController {
  async show({ auth }: HttpContext) {
    const accounts = await MailAccount.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('isDefault', 'desc')
      .orderBy('id')
    return {
      mail: {
        canFetch: accounts.some((account) => account.canFetch),
        accounts: accounts.map((account) => ({
          id: account.id,
          label: account.label,
          emailAddress: account.emailAddress,
          displayName: account.displayName,
          signature: account.signature,
          isDefault: account.isDefault,
          canFetch: account.canFetch,
          canSend: account.canSend,
          lastSyncError: account.lastSyncError,
        })),
      },
      ai: { enabled: LocalAi.enabled(), downloadsAllowed: LocalAi.downloadsAllowed() },
    }
  }
}
