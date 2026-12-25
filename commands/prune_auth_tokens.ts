import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Deletes expired magic-link tokens. Used tokens are already deleted when
 * redeemed, and expired ones are cleared whenever a link is sent; this cleans
 * up the rest, and the mail keys of iPhones that haven't opened the app for
 * 90 days (MailDeviceService). Safe to run anytime, e.g. daily from cron:
 *
 *   node ace auth:prune-tokens
 */
export default class PruneAuthTokens extends BaseCommand {
  static commandName = 'auth:prune-tokens'
  static description = 'Delete expired magic-link tokens and iPhone mail keys'

  static options: CommandOptions = {
    startApp: true,
  }

  async run() {
    const { default: MagicLinkService } = await import('#services/magic_link_service')
    const removed = await MagicLinkService.pruneExpired()
    this.logger.success(`Removed ${removed} expired token(s)`)
    const { default: MailDeviceService } = await import('#services/mail/mail_device_service')
    const phones = await MailDeviceService.pruneExpired()
    if (phones) this.logger.success(`Removed ${phones} expired mail key(s)`)
  }
}
