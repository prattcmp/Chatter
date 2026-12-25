import type { HttpContext } from '@adonisjs/core/http'
import { checkRule } from '#shared/mail/rules'
import Rule from '#models/mail/rule'
import RulesService from '#services/mail/rules_service'
import { listItem } from '#services/mail/message_presenter'
import { reorderValidator, ruleValidator } from '#validators/mail/message'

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

  /** What a rule (saved or not) would catch among the newest Inbox messages, changing nothing. */
  async preview({ auth, request, response }: HttpContext) {
    const input = await this.validated(request)
    if ('error' in input) return response.unprocessableEntity({ error: input.error })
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
