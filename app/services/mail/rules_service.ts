import { DateTime } from 'luxon'
import type { Folder } from '#shared/mail/folders'
import { formatAddressList } from '#shared/mail/addresses'
import { ruleMatches, type RuleAction, type RuleSubject } from '#shared/mail/rules'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import LocalAi from '#services/mail/local_ai'
import Label from '#models/mail/label'
import CustomFolder from '#models/mail/custom_folder'
import ImapWriter from '#services/mail/imap_writer'
import { runInBackground } from '#services/mail/background'
import { sqlTime } from '#services/database'
import MailSeal from '#services/mail/mail_seal'

/** How long new mail waits for the local AI on its owner's computer. */
const WAITS_DAYS = 30

type RuleLike = Pick<Rule, 'match' | 'conditions' | 'actions' | 'stopProcessing'> & {
  id?: number
}

/** Why a condition couldn't be checked (a model that isn't downloaded, say). */
export type RuleTrouble = { ruleId?: number; error: string }

function subjectOf(message: Message): RuleSubject {
  return {
    from: formatAddressList(message.from ? [message.from] : []),
    to: formatAddressList(message.to),
    cc: formatAddressList(message.cc),
    subject: message.subject,
    body: message.textBody,
    hasAttachments:
      Number(message.$extras.attachments_count ?? message.attachments?.length ?? 0) > 0,
    accountId: message.mailAccountId,
  }
}

/**
 * Mail rules, in order, on new mail in the Inbox (and on demand). Each
 * matching rule's actions run; a rule can stop the ones after it. A move
 * on a message from an IMAP account is made on its server too.
 */
export default class RulesService {
  /** Throws if a local AI question can't be asked. */
  static matches(rule: RuleLike, message: Message) {
    const subject = subjectOf(message)
    return ruleMatches(rule, subject, (condition) =>
      LocalAi.ask(condition.model, condition.question, {
        from: subject.from,
        to: subject.to,
        subject: subject.subject,
        body: subject.body,
      })
    )
  }

  /** Does what a rule says to a message. Returns whether anything changed. */
  static async apply(actions: RuleAction[], message: Message) {
    let changed = false
    let movedTo: Folder | null = null
    for (const action of actions) {
      if (action.type === 'mark_read' && !message.isRead) {
        message.isRead = true
        changed = true
      } else if (action.type === 'star' && !message.isStarred) {
        message.isStarred = true
        message.flagColor = message.flagColor ?? 'red'
        changed = true
      } else if (action.type === 'label') {
        const label = await Label.query()
          .where('id', action.labelId)
          .where('userId', message.userId)
          .first()
        if (label) {
          await message.related('labels').sync([label.id], false)
          changed = true
        }
      } else if (action.type === 'move' && action.folder === 'custom') {
        const folder = await CustomFolder.query()
          .where('id', action.customFolderId)
          .where('userId', message.userId)
          .first()
        if (folder && !(message.folder === 'custom' && message.customFolderId === folder.id)) {
          message.merge({ folder: 'custom', customFolderId: folder.id, previousFolder: null })
          movedTo = 'custom'
          changed = true
        }
      } else if (action.type === 'move' && message.folder !== action.folder) {
        message.previousFolder = action.folder === 'trash' ? message.folder : null
        message.folder = action.folder
        if (action.folder !== 'trash') message.customFolderId = null
        movedTo = action.folder
        changed = true
      }
    }
    if (changed) {
      await message.save()
      ImapWriter.queueSync(message, { moved: movedTo !== null })
    }
    return changed
  }

  /**
   * Runs a user's rules on one message, as new mail arrives. A rule whose
   * condition can't be checked (its model isn't downloaded) is skipped.
   */
  static async run(message: Message, rules?: Rule[]) {
    const list =
      rules ??
      (await Rule.query()
        .where('userId', message.userId)
        .where('enabled', true)
        .orderBy('position')
        .orderBy('id'))
    if (!list.length) return { matched: [] as number[], troubles: [] as RuleTrouble[] }
    if (!message.$preloaded.attachments) await message.load('attachments')

    const matched: number[] = []
    const troubles: RuleTrouble[] = []
    for (const rule of list) {
      if (message.folder !== 'inbox' && matched.length) break
      try {
        if (!(await this.matches(rule, message))) continue
      } catch (error) {
        troubles.push({ ruleId: rule.id, error: (error as Error).message })
        continue
      }
      matched.push(rule.id)
      if ((await this.apply(rule.actions, message)) && !message.filteredByRuleId) {
        message.filteredByRuleId = rule.id
        await message.save()
      }
      if (rule.stopProcessing) break
    }
    return { matched, troubles }
  }

  /** New mail arrived in the Inbox: run the rules after answering whoever delivered it. */
  static queue(message: Message) {
    runInBackground(`rules for message ${message.id}`, async () => {
      const fresh = await Message.find(message.id)
      // Its text is only here, in memory, if it's kept encrypted.
      if (fresh?.folder === 'inbox' && (await MailSeal.carry(message, fresh))) await this.run(fresh)
    })
  }

  /**
   * Tries a rule (saved or not) on the newest messages of a folder without
   * changing anything, so you can see what it would catch.
   */
  static async preview(userId: number, rule: RuleLike, folder: Folder = 'inbox', limit = 25) {
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', folder)
      .withCount('attachments')
      .orderBy('date', 'desc')
      .limit(limit)
    const results: { id: number; matches: boolean; error?: string }[] = []
    for (const message of messages) {
      try {
        results.push({ id: message.id, matches: await this.matches(rule, message) })
      } catch (error) {
        results.push({ id: message.id, matches: false, error: (error as Error).message })
        // The same trouble would repeat for every message.
        break
      }
    }
    return { messages, results }
  }

  /**
   * Does what a rule says to messages a device found it matches: it's the one
   * that can read them, when they're kept encrypted.
   */
  static async applyTo(userId: number, rule: Rule, ids: number[]) {
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', 'inbox')
      .whereIn('id', ids)
    let changed = 0
    for (const message of messages) {
      if (!(await this.apply(rule.actions, message))) continue
      changed++
      if (!message.filteredByRuleId) {
        message.filteredByRuleId = rule.id
        await message.save()
      }
    }
    return { changed }
  }

  /** The rules a device found a message matches. What they do needs none of its text. */
  static async applyMatched(message: Message, ids: number[]) {
    if (!ids.length) return false
    const rules = await Rule.query()
      .where('userId', message.userId)
      .where('enabled', true)
      .whereIn('id', ids)
    const byId = new Map(rules.map((rule) => [rule.id, rule]))
    let changed = false
    for (const id of ids) {
      const rule = byId.get(id)
      if (!rule || message.folder !== 'inbox') continue
      if (!(await this.apply(rule.actions, message))) continue
      changed = true
      if (!message.filteredByRuleId) {
        message.filteredByRuleId = rule.id
        await message.save()
      }
    }
    return changed
  }

  /**
   * New mail that a phone brought in, still to be shown to the local AI: only
   * the person's desktop app can (the mail is sealed, and it has the models).
   * Newest first. Not what they've since moved, or what has waited too long
   * for sorting it to be anything but a surprise.
   */
  static async waiting(userId: number) {
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', 'inbox')
      .whereNotNull('rulesWaiting')
      .where('createdAt', '>', sqlTime(DateTime.now().minus({ days: WAITS_DAYS })))
      .orderBy('date', 'desc')
      .orderBy('id', 'desc')
      .limit(500)
    return messages.map(({ id, rulesWaiting }) => ({ id, rules: rulesWaiting! }))
  }

  /** What the local AI found, on the desktop app: which it could check, and which of those match. */
  static async settle(userId: number, id: number, checked: number[], matched: number[]) {
    const message = await Message.query().where('userId', userId).where('id', id).first()
    const waiting = message?.rulesWaiting
    // Another computer was first, or it's gone.
    if (!message || !waiting) return { changed: false }
    const left = waiting.filter((rule) => !checked.includes(rule))
    await message.merge({ rulesWaiting: left.length ? left : null }).save()
    const found = waiting.filter((rule) => checked.includes(rule) && matched.includes(rule))
    return { changed: await this.applyMatched(message, found) }
  }

  /** Runs one rule on everything in a folder now. */
  static async runNow(userId: number, rule: Rule, folder: Folder = 'inbox', limit = 1000) {
    const messages = await Message.query()
      .where('userId', userId)
      .where('folder', folder)
      .preload('attachments')
      .orderBy('date', 'desc')
      .limit(limit)
    let changed = 0
    for (const message of messages) {
      if (!(await this.matches(rule, message))) continue
      if (await this.apply(rule.actions, message)) {
        changed++
        if (!message.filteredByRuleId) {
          message.filteredByRuleId = rule.id
          await message.save()
        }
      }
    }
    return { checked: messages.length, changed }
  }
}
