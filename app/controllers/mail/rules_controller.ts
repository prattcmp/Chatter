import type { HttpContext } from '@adonisjs/core/http'
import { checkRule } from '#shared/mail/rules'
import Rule from '#models/mail/rule'
import RulesService from '#services/mail/rules_service'
import { listItem, sealedSummary } from '#services/mail/message_presenter'
import Message from '#models/mail/message'
import MailSealing from '#services/mail/mail_sealing'
import {
  applyRuleValidator,
  reorderValidator,
  ruleValidator,
  settleRulesValidator,
} from '#validators/mail/message'

function ruleJson(rule: Rule) {
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    position: rule.position,
    match: rule.match,
    conditions: rule.conditions,
    actions: rule.actions,
    stopProcessing: rule.stopProcessing,
  }
}

/** For apps from before mail could be kept encrypted. */
const ON_DEVICE = {
  code: 'E_MAIL_SEALED',
  error: 'Your mail is encrypted, so this runs on your device. Update Chatter to use it.',
}

/**
 * Mail rules (shared/rules.ts): listed, made, changed, reordered, tried on
 * recent mail without changing it, and run on the Inbox now.
 */
export default class RulesController {
  async index({ auth }: HttpContext) {
    const rules = await Rule.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('position')
      .orderBy('id')
    return { rules: rules.map(ruleJson) }
  }

  async store({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const input = await this.validated(request)
    if ('error' in input) return response.unprocessableEntity({ error: input.error })
    const last = await Rule.query().where('userId', user.id).max('position as max').first()
    const rule = await Rule.create({
      userId: user.id,
      ...input,
      position: Number(last?.$extras.max ?? 0) + 1,
    })
    return response.created({ rule: ruleJson(rule) })
  }

  async update({ auth, params, request, response }: HttpContext) {
    const rule = await this.find(auth.getUserOrFail().id, params.id)
    const input = await this.validated(request)
    if ('error' in input) return response.unprocessableEntity({ error: input.error })
    rule.merge(input)
    await rule.save()
    return { rule: ruleJson(rule) }
  }

  async destroy({ auth, params }: HttpContext) {
    const rule = await this.find(auth.getUserOrFail().id, params.id)
    await rule.delete()
    return { deleted: true }
  }

  async reorder({ auth, request }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const { ids } = await request.validateUsing(reorderValidator)
    for (const [index, id] of ids.entries()) {
      await Rule.query()
        .where('userId', userId)
        .where('id', id)
        .update({ position: index + 1 })
    }
    return this.index({ auth } as HttpContext)
  }

  /**
   * The Inbox's newest messages with their text, a page at a time, for a
   * device to try a rule on: only it can read them (preview and run do this
   * here for mail that isn't kept encrypted).
   */
  async inbox({ auth, request }: HttpContext) {
    // Or these ones, which wait for the local AI.
    const ids = String(request.qs().ids ?? '')
      .split(',')
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0)
    const page = Math.min(Math.max(1, Number(request.qs().page) || 1), 20)
    const result = await Message.query()
      .where('userId', auth.getUserOrFail().id)
      .where('folder', 'inbox')
      .if(ids.length, (query) => query.whereIn('id', ids.slice(0, 50)))
      .withCount('attachments')
      .orderBy('date', 'desc')
      .orderBy('id', 'desc')
      .paginate(page, 50)
    return {
      messages: result.all().map((message) => ({
        ...listItem(message),
        ...(message.sealKey
          ? { sealed: sealedSummary(message, { text: true }) }
          : { cc: message.cc, text: message.textBody }),
      })),
      hasMore: result.hasMorePages && page < 20,
    }
  }

  /** New mail whose rules ask the local AI: the person's desktop app has yet to. */
  async waiting({ auth }: HttpContext) {
    return { waiting: await RulesService.waiting(auth.getUserOrFail().id) }
  }

  async settle({ auth, params, request }: HttpContext) {
    const { checked, matched } = await request.validateUsing(settleRulesValidator)
    return RulesService.settle(auth.getUserOrFail().id, Number(params.id), checked, matched)
  }

  /** Does what a rule says to the messages a device found it matches. */
  async apply({ auth, params, request }: HttpContext) {
    const user = auth.getUserOrFail()
    const rule = await this.find(user.id, params.id)
    const { ids } = await request.validateUsing(applyRuleValidator)
    return RulesService.applyTo(user.id, rule, ids)
  }

  /** What a rule (saved or not) would catch among the newest Inbox messages, changing nothing. */
  async preview({ auth, request, response }: HttpContext) {
    const input = await this.validated(request)
    if ('error' in input) return response.unprocessableEntity({ error: input.error })
    if (await MailSealing.on(auth.getUserOrFail().id)) return response.conflict(ON_DEVICE)
    const { messages, results } = await RulesService.preview(auth.getUserOrFail().id, {
      ...input,
      stopProcessing: input.stopProcessing ?? false,
    })
    const byId = new Map(messages.map((m) => [m.id, m]))
    const error = results.find((r) => r.error)?.error ?? null
    return {
      checked: results.length,
      error,
      matches: results.filter((r) => r.matches).map((r) => listItem(byId.get(r.id)!)),
    }
  }

  async run({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const rule = await this.find(user.id, params.id)
    if (await MailSealing.on(user.id)) return response.conflict(ON_DEVICE)
    try {
      return await RulesService.runNow(user.id, rule)
    } catch (error) {
      return response.unprocessableEntity({ error: (error as Error).message })
    }
  }

  private async validated(request: HttpContext['request']) {
    const input = await request.validateUsing(ruleValidator)
    const checked = checkRule(input)
    if ('error' in checked) return checked
    return {
      name: input.name,
      enabled: input.enabled ?? true,
      match: input.match,
      stopProcessing: input.stopProcessing ?? false,
      conditions: checked.conditions,
      actions: checked.actions,
    }
  }

  private find(userId: number, id: unknown) {
    return Rule.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
