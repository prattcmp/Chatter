import { args, BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'

/**
 * Downloads a local AI model for mail rules, whatever LOCAL_AI_DOWNLOADS
 * says (that only governs the app). Without a name, lists the models.
 *
 *   node ace ai:download qwen2.5-0.5b
 */
export default class AiDownload extends BaseCommand {
  static commandName = 'ai:download'
  static description = 'Download a local Qwen model for mail rules (no name: list them)'

  static options: CommandOptions = {
    startApp: true,
  }

  @args.string({ required: false, description: 'The model, e.g. qwen2.5-0.5b' })
  declare model?: string

  async run() {
    const { default: LocalAi, MODELS } = await import('#services/mail/local_ai')
    if (!this.model) {
      for (const model of MODELS) {
        const here = (await LocalAi.isDownloaded(model.key)) ? '  (downloaded)' : ''
        this.logger.info(`${model.key.padEnd(14)} ${model.name}, about ${model.size}${here}`)
      }
      return
    }
    if (!LocalAi.find(this.model)) {
      this.logger.error(`No model called ${this.model}. Run "node ace ai:download" to list them.`)
      this.exitCode = 1
      return
    }
    LocalAi.startDownload(this.model)
    const timer = setInterval(() => {
      const state = LocalAi.downloadState(this.model!)
      if (state?.total) {
        this.logger.info(`${Math.round((state.received / state.total) * 100)}%`)
      }
    }, 5000)
    try {
      await LocalAi.waitForDownload(this.model)
      this.logger.success(`Downloaded ${this.model}.`)
    } catch (error) {
      this.logger.error((error as Error).message)
      this.exitCode = 1
    } finally {
      clearInterval(timer)
    }
  }
}
