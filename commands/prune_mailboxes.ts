import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Deletes expired chat data: unread messages, unused mailboxes, old passes
 * and invitations. Run daily by deploy/release.sh maintenance:
 *
 *   node ace chat:prune
 */
export default class PruneMailboxes extends BaseCommand {
  static commandName = 'chat:prune'
  static description = 'Delete expired chat mailboxes, messages and passes'

  static options: CommandOptions = {
    startApp: true,
  }

  async run() {
    const { pruneExpired } = await import('#services/anonymous')
    await pruneExpired()
    this.logger.success('Removed expired chat data')
  }
}
