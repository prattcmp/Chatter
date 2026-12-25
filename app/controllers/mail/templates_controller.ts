import type { HttpContext } from '@adonisjs/core/http'
import Template from '#models/mail/template'
import { templateValidator } from '#validators/mail/message'

function templateJson(template: Template) {
  return { id: template.id, name: template.name, subject: template.subject, body: template.body }
}

/** Saved messages to start from (Settings → Templates, and the composer's Templates menu). */
export default class TemplatesController {
  async index({ auth }: HttpContext) {
    const templates = await Template.query()
      .where('userId', auth.getUserOrFail().id)
      .orderBy('name')
      .orderBy('id')
    return { templates: templates.map(templateJson) }
  }

  async store({ auth, request, response }: HttpContext) {
    const input = await request.validateUsing(templateValidator)
    const template = await Template.create({
      userId: auth.getUserOrFail().id,
      name: input.name,
      subject: input.subject ?? '',
      body: input.body,
    })
    return response.created({ template: templateJson(template) })
  }

  async update({ auth, params, request }: HttpContext) {
    const template = await this.find(auth.getUserOrFail().id, params.id)
    const input = await request.validateUsing(templateValidator)
    template.merge({ name: input.name, subject: input.subject ?? '', body: input.body })
    await template.save()
    return { template: templateJson(template) }
  }

  async destroy({ auth, params }: HttpContext) {
    const template = await this.find(auth.getUserOrFail().id, params.id)
    await template.delete()
    return { deleted: true }
  }

  private find(userId: number, id: unknown) {
    return Template.query().where('userId', userId).where('id', Number(id)).firstOrFail()
  }
}
