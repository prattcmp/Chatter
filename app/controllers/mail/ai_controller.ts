import type { HttpContext } from '@adonisjs/core/http'
import { formatAddressList } from '#shared/mail/addresses'
import Message from '#models/mail/message'
import LocalAi, { LocalAiError } from '#services/mail/local_ai'
import MailSeal from '#services/mail/mail_seal'
import LocalMailMode from '#services/local_mail_mode'
import { aiAskValidator, aiTryValidator } from '#validators/mail/message'

/**
 * Local AI models for mail rules (Settings → Local AI): which Qwen models
 * are offered and downloaded, downloading and removing them, and trying a
 * question on one message.
 */
export default class AiController {
  async index() {
    return {
      enabled: LocalAi.enabled(),
      downloadsAllowed: LocalAi.downloadsAllowed(),
      runtime: LocalAi.enabled() ? await LocalAi.runtimeAvailable() : false,
      models: LocalAi.enabled() ? await LocalAi.list() : [],
    }
  }

  async download({ params, response }: HttpContext) {
    if (!LocalAi.downloadsAllowed()) {
      return response.forbidden({
        error: "Models can't be added from here. Ask the person who looks after your Chatter.",
      })
    }
    try {
      LocalAi.startDownload(String(params.key))
    } catch (error) {
      if (error instanceof LocalAiError) return response.notFound({ error: error.message })
      throw error
    }
    return response.accepted({ models: await LocalAi.list() })
  }

  async destroy({ params, response }: HttpContext) {
    if (!LocalAi.downloadsAllowed()) {
      return response.forbidden({
        error: "Models can't be removed from here. Ask the person who looks after your Chatter.",
      })
    }
    try {
      await LocalAi.remove(String(params.key))
    } catch (error) {
      if (error instanceof LocalAiError) return response.notFound({ error: error.message })
      throw error
    }
    return { models: await LocalAi.list() }
  }

  /** Asks a model a question about one of your messages, and says how long it took. */
  async try({ auth, params, request, response }: HttpContext) {
    const { question, messageId, keys } = await request.validateUsing(aiTryValidator)
    const message = await Message.query()
      .where('userId', auth.getUserOrFail().id)
      .where('id', messageId)
      .firstOrFail()
    await MailSeal.release(message, keys)
    const started = Date.now()
    try {
      const answer = await LocalAi.ask(String(params.key), question, {
        from: formatAddressList(message.from ? [message.from] : []),
        to: formatAddressList(message.to),
        subject: message.subject,
        body: message.textBody,
      })
      return { answer, ms: Date.now() - started }
    } catch (error) {
      return response.unprocessableEntity({ error: (error as Error).message })
    }
  }

  /**
   * Asks about an email the desktop app sends along: one it opened itself, as
   * nothing else can. Only in its own engine, on the same computer. No
   * Chatter server takes one.
   */
  async ask({ params, request, response }: HttpContext) {
    if (!LocalMailMode.enabled) return response.notFound({ error: 'Not served here.' })
    const { question, email } = await request.validateUsing(aiAskValidator)
    const started = Date.now()
    try {
      const answer = await LocalAi.ask(String(params.key), question, {
        from: email.from ?? '',
        to: email.to ?? '',
        subject: email.subject ?? '',
        body: email.body ?? '',
      })
      return { answer, ms: Date.now() - started }
    } catch (error) {
      return response.unprocessableEntity({ error: (error as Error).message })
    }
  }
}
