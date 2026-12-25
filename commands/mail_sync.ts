import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Fetches new mail for every account with an IMAP server set
 * (Settings → Email). Run it from cron, every few minutes:
 *
 *   *\/5 * * * * cd /opt/chatter/current && node ace mail:sync
 */
export default class MailSync extends BaseCommand {
  static commandName = 'mail:sync'
  static description = 'Fetch new mail from every account with an IMAP server set'

  static options: CommandOptions = {
    startApp: true,
  }

  async run() {
    const { default: MailSyncService } = await import('#services/mail/mail_sync_service')
    const { accounts, fetched, failed } = await MailSyncService.syncAll()
    this.logger.info(
      `Checked ${accounts} account${accounts === 1 ? '' : 's'}: ${fetched} new message${fetched === 1 ? '' : 's'}${failed ? `, ${failed} failed (see Settings → Email)` : ''}.`
    )
    // Scheduled sends and snoozed messages that are due, in case no web server is running.
    const { default: Scheduler } = await import('#services/mail/scheduler')
    const { sent, woken } = await Scheduler.runDue()
    if (sent || woken) this.logger.info(`Sent ${sent} scheduled, brought back ${woken} snoozed.`)
    const { drainBackground } = await import('#services/mail/background')
    await drainBackground()
    if (failed) this.exitCode = 1
  }
}
