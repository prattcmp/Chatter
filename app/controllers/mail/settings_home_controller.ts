import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import Contact from '#models/mail/contact'
import CustomFolder from '#models/mail/custom_folder'
import Label from '#models/mail/label'
import MailSettings from '#models/mail/mail_settings'
import Rule from '#models/mail/rule'
import Template from '#models/mail/template'
import TrustedSender from '#models/mail/trusted_sender'
import { transact } from '#services/database'
import { keepsMail } from '#services/mail/mailbox_view'
import { type RuleAction, checkRule } from '#shared/mail/rules'
import { mirrorParts } from '#controllers/mail/mirror_controller'

const movedValidator = vine.create(mirrorParts)

/**
 * Labels, folders, rules, templates and trusted senders, all at once. They're
 * kept here while this server has mail of the person's to use them on. For
 * someone with Private mailboxes alone they're in their vault, which this
 * server can't read (shared/mail/private/settings.ts), and nothing stays here.
 */
export default class MailSettingsHomeController {
  async show({ auth }: HttpContext) {
    const { id } = auth.getUserOrFail()
    const [labels, folders, rules, templates, senders] = await Promise.all([
      Label.query().where('userId', id),
      CustomFolder.query().where('userId', id),
      Rule.query().where('userId', id).orderBy('position').orderBy('id'),
      Template.query().where('userId', id),
      TrustedSender.query().where('userId', id),
    ])
    return {
      labels: labels.map((one) => ({ id: one.id, name: one.name, color: one.color })),
      folders: folders.map((one) => ({ id: one.id, name: one.name })),
      rules: rules.map((one) => {
        const { name, enabled, position, match, conditions, actions, stopProcessing } = one
        const rest = { name, enabled, position, match, conditions, actions, stopProcessing }
        return { id: one.id, ...rest }
      }),
      templates: templates.map(({ id: own, name, subject, body }) => ({
        ...{ id: own, name },
        ...{ subject: subject ?? '', body: body ?? '' },
      })),
      trustedSenders: senders.map(({ address }) => address),
    }
  }

  /**
   * Takes them over from the person's vault, now that this server fetches one
   * of their mailboxes. What's here by the same name is taken for the same.
   * Answers with the numbers they have from now on.
   */
  async store({ auth, request }: HttpContext) {
    const userId = auth.getUserOrFail().id
    const input = await request.validateUsing(movedValidator)
    return transact(async (client) => {
      const labels = new Map<number, number>()
      for (const { id, name, color } of input.labels) {
        const one = await Label.firstOrCreate({ userId, name }, { userId, name, color }, { client })
        labels.set(id, one.id)
      }
      const folders = new Map<number, number>()
      for (const { id, name } of input.folders) {
        const one = await CustomFolder.firstOrCreate({ userId, name }, { userId, name }, { client })
        folders.set(id, one.id)
      }
      for (const { name, subject, body } of input.templates) {
        const text = { subject: subject ?? '', body: body ?? '' }
        await Template.firstOrCreate({ userId, name }, { userId, name, ...text }, { client })
      }
      for (const address of new Set(input.trustedSenders.map((one) => one.toLowerCase()))) {
        await TrustedSender.firstOrCreate({ userId, address }, { userId, address }, { client })
      }
      for (const raw of input.rules) {
        const checked = checkRule(raw)
        if ('error' in checked) continue
        const actions = checked.actions.flatMap((action): RuleAction[] => {
          if (action.type === 'label') {
            const labelId = labels.get(action.labelId)
            return labelId ? [{ ...action, labelId }] : []
          }
          if (action.type !== 'move' || action.folder !== 'custom') return [action]
          const customFolderId = folders.get(action.customFolderId)
          return customFolderId ? [{ ...action, customFolderId }] : []
        })
        if (!actions.length) continue
        const { name, enabled, position, match, stopProcessing } = raw
        const { conditions } = checked
        const same = await Rule.query({ client }).where({ userId, name }).first()
        if (same && JSON.stringify(same.conditions) === JSON.stringify(conditions)) continue
        const rule = { userId, name, enabled, position, match, stopProcessing, conditions, actions }
        await Rule.create(rule, { client })
      }
      return { labels: [...labels], folders: [...folders] }
    })
  }

  /** They're in the vault now. */
  async destroy({ auth, response }: HttpContext) {
    const { id } = auth.getUserOrFail()
    if (await keepsMail(id)) {
      return response.conflict({ error: 'This server still has mail that needs them.' })
    }
    await transact(async (client) => {
      for (const kind of [Label, CustomFolder, Rule, Template, TrustedSender, Contact]) {
        await kind.query({ client }).where('userId', id).delete()
      }
      await MailSettings.query({ client }).where('userId', id).delete()
    })
    return { deleted: true }
  }
}
