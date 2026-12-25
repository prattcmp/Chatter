import type { Folder } from '#shared/mail/folders'
import { formatAddressList } from '#shared/mail/addresses'
import {
  matchesText,
  type RuleAction,
  type RuleCondition,
  type RuleSubject,
} from '#shared/mail/rules'
import Message from '#models/mail/message'
import Rule from '#models/mail/rule'
import LocalAi from '#services/mail/local_ai'
import Label from '#models/mail/label'
import CustomFolder from '#models/mail/custom_folder'
import ImapWriter from '#services/mail/imap_writer'
import { runInBackground } from '#services/mail/background'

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

/** Plain conditions are checked first; a local AI question only when it can still matter. */
const isAi = (condition: RuleCondition) => condition.field === 'ai'

/**
 * Mail rules, in order, on new mail in the Inbox (and on demand). Each
 * matching rule's actions run; a rule can stop the ones after it. A move
 * on a message from an IMAP account is made on its server too.
 */
export default class RulesService {
  /** Whether one condition matches. Throws if a local AI question can't be asked. */
  static async check(condition: RuleCondition, message: Message): Promise<boolean> {
    const subject = subjectOf(message)
    switch (condition.field) {
      case 'has_attachments':
        return subject.hasAttachments === condition.value
      case 'account':
        return subject.accountId === condition.value
      case 'ai':
        return LocalAi.ask(condition.model, condition.question, {
          from: subject.from,
          to: subject.to,
          subject: subject.subject,
          body: subject.body,
        })
      case 'anywhere':
        return condition.op === 'not_contains'
          ? [subject.from, subject.to, subject.cc, subject.subject, subject.body].every((text) =>
              matchesText(text, 'not_contains', condition.value)
            )
          : [subject.from, subject.to, subject.cc, subject.subject, subject.body].some((text) =>
              matchesText(text, condition.op, condition.value)
            )
      default:
        return matchesText(subject[condition.field], condition.op, condition.value)
    }
  }

  static async matches(rule: RuleLike, message: Message) {
    const ordered = [...rule.conditions].sort((a, b) => Number(isAi(a)) - Number(isAi(b)))
    for (const condition of ordered) {
      const hit = await this.check(condition, message)
      if (rule.match === 'all' && !hit) return false
      if (rule.match === 'any' && hit) return true
    }
    return rule.match === 'all'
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
      if (fresh && fresh.folder === 'inbox') await this.run(fresh)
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
