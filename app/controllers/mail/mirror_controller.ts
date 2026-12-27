import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import vine from '@vinejs/vine'
import { DateTime } from 'luxon'
import CustomFolder from '#models/mail/custom_folder'
import Label from '#models/mail/label'
import MailSettings from '#models/mail/mail_settings'
import Rule from '#models/mail/rule'
import Template from '#models/mail/template'
import TrustedSender from '#models/mail/trusted_sender'
import LocalMailMode from '#services/local_mail_mode'
import { checkRule, type RuleAction, type RuleCondition } from '#shared/mail/rules'
import { FLAG_COLORS } from '#shared/mail/flags'

const id = () => vine.number().withoutDecimals()

/** What the Email tab's settings are made of, but for the vacation reply. */
export const mirrorParts = {
  labels: vine
    .array(
      vine.object({
        id: id().positive(),
        name: vine.string().maxLength(60),
        color: vine.enum(FLAG_COLORS),
      })
    )
    .maxLength(500),
  /** The Chatter server's own folders, by id: for rules that move mail into one. */
  folders: vine
    .array(vine.object({ id: id().positive(), name: vine.string().maxLength(200) }))
    .maxLength(1000),
  rules: vine
    .array(
      vine.object({
        id: id().positive(),
        name: vine.string().maxLength(100),
        enabled: vine.boolean(),
        position: id(),
        match: vine.enum(['all', 'any']),
        stopProcessing: vine.boolean(),
        conditions: vine.array(vine.any()).maxLength(20),
        actions: vine.array(vine.any()).maxLength(20),
      })
    )
    .maxLength(500),
  templates: vine
    .array(
      vine.object({
        id: id().positive(),
        name: vine.string().maxLength(100),
        subject: vine.string().maxLength(998).nullable().optional(),
        body: vine.string().maxLength(200_000).nullable().optional(),
      })
    )
    .maxLength(500),
  trustedSenders: vine.array(vine.string().maxLength(254)).maxLength(5000),
}

export const mirrorValidator = vine.create({
  ...mirrorParts,
  vacation: vine.object({
    enabled: vine.boolean(),
    startsAt: vine.string().maxLength(40).nullable(),
    endsAt: vine.string().maxLength(40).nullable(),
    // Empty ones arrive as null (the body parser's way with empty strings).
    subject: vine.string().maxLength(200).nullable().optional(),
    body: vine.string().maxLength(10_000).nullable().optional(),
    contactsOnly: vine.boolean(),
  }),
})

/**
 * PUT /api/mail/mirror, in local mail mode only: copies of the settings kept
 * on the Chatter server, so this computer's mailboxes follow them too. The
 * desktop app sends them all whenever one changes (frontend/mail/lib/sources.ts).
 *
 * Labels, rules and templates keep the server's ids (a message's labels mean
 * the same in both). Folders don't: this engine makes its own as it finds
 * them on its mailboxes, so a rule moving mail into one of the server's
 * folders moves it into the folder of the same name here.
 */
export default class MailMirrorController {
  async update({ auth, request, response }: HttpContext) {
    if (!LocalMailMode.enabled) return response.notFound({ error: 'Not served here.' })
    const userId = auth.getUserOrFail().id
    const input = await request.validateUsing(mirrorValidator)
    const serverFolders = new Map(input.folders.map((f) => [f.id, f.name]))

    await db.transaction(async (trx) => {
      /* Labels: the server's, by id. A label gone there goes from messages here too. */
      const labelIds = input.labels.map((l) => l.id)
      await Label.query({ client: trx })
        .where('userId', userId)
        .if(labelIds.length, (q) => q.whereNotIn('id', labelIds))
        .delete()
      for (const label of input.labels) {
        // Names are unique per person: one renamed onto another's old name is freed first.
        await Label.query({ client: trx })
          .where('userId', userId)
          .where('name', label.name)
          .whereNot('id', label.id)
          .delete()
        await Label.updateOrCreate(
          { id: label.id },
          { id: label.id, userId, name: label.name, color: label.color },
          { client: trx }
        )
      }

      /* Rules: replaced, with folders and accounts as this engine numbers them. */
      const folderHere = async (serverId: number) => {
        // Negative: one of this engine's own folders (as the app numbers them).
        if (serverId < 0) return -serverId
        const name = serverFolders.get(serverId)
        if (!name) return null
        const folder = await CustomFolder.firstOrCreate(
          { userId, name },
          { userId, name },
          { client: trx }
        )
        return folder.id
      }
      await Rule.query({ client: trx }).where('userId', userId).delete()
      for (const raw of input.rules) {
        const checked = checkRule(raw)
        if ('error' in checked) continue
        const actions: RuleAction[] = []
        for (const action of checked.actions) {
          if (action.type === 'move' && action.folder === 'custom') {
            const customFolderId = await folderHere(action.customFolderId)
            if (customFolderId) actions.push({ ...action, customFolderId })
          } else actions.push(action)
        }
        // An account of the server's never brings mail here (0 is no account).
        const conditions: RuleCondition[] = checked.conditions.map((c) =>
          c.field === 'account' && c.value !== null
            ? { ...c, value: c.value < 0 ? -c.value : 0 }
            : c
        )
        await Rule.create(
          {
            id: raw.id,
            userId,
            name: raw.name,
            enabled: raw.enabled,
            position: raw.position,
            match: raw.match,
            stopProcessing: raw.stopProcessing,
            conditions,
            actions,
          },
          { client: trx }
        )
      }

      /* Templates and trusted senders: replaced. */
      await Template.query({ client: trx }).where('userId', userId).delete()
      for (const template of input.templates) {
        await Template.create(
          {
            id: template.id,
            userId,
            name: template.name,
            subject: template.subject ?? '',
            body: template.body ?? '',
          },
          { client: trx }
        )
      }
      await TrustedSender.query({ client: trx }).where('userId', userId).delete()
      for (const address of new Set(input.trustedSenders.map((a) => a.toLowerCase()))) {
        await TrustedSender.create({ userId, address }, { client: trx })
      }

      /* The vacation auto-reply, for mail coming in here too. */
      const settings =
        (await MailSettings.find(userId, { client: trx })) ??
        new MailSettings().merge({ userId, vacationEnabled: false, vacationContactsOnly: false })
      const when = (value: string | null) => (value ? DateTime.fromISO(value) : null)
      settings.merge({
        vacationEnabled: input.vacation.enabled,
        vacationStartsAt: when(input.vacation.startsAt),
        vacationEndsAt: when(input.vacation.endsAt),
        vacationSubject: input.vacation.subject || null,
        vacationBody: input.vacation.body || null,
        vacationContactsOnly: input.vacation.contactsOnly,
      })
      await settings.useTransaction(trx).save()
    })
    return { mirrored: true }
  }
}
