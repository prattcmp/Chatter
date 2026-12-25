import type { HttpContext } from '@adonisjs/core/http'
import MailAccount from '#models/mail/mail_account'
import LocalAi from '#services/mail/local_ai'
import MailOAuthService from '#services/mail/mail_oauth_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'

/**
 * What the Email tab starts with: your accounts, which kinds of account
 * this server can add, and whether rules can ask a local AI model.
 */
export default class StateController {
  async show({ auth }: HttpContext) {
    const accounts = await MailAccount.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('isDefault', 'desc')
      .orderBy('id')
    const oauth = MailOAuthService.enabled()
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
        })),
        providers: {
          google: oauth.includes('google'),
          microsoft: oauth.includes('microsoft'),
          proton: ProtonBridgeService.enabled,
          protonMailApps: ProtonBridgeService.publicEndpoints() !== null,
        },
      },
      ai: { enabled: LocalAi.enabled(), downloadsAllowed: LocalAi.downloadsAllowed() },
    }
  }
}
