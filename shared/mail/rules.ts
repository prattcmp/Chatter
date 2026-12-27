/**
 * Mail rules: what they can look at and what they can do. Shared by the
 * server (which checks and runs them, app/services/rules_service.ts) and
 * the app (which edits them).
 *
 * A rule has conditions (all must match, or any one) and actions. One kind
 * of condition is a question a local AI model answers yes or no about the
 * message ("Is this a newsletter?"); see app/services/local_ai.ts.
 */
import type { Folder } from './folders.js'

export const TEXT_FIELDS = ['from', 'to', 'cc', 'subject', 'body', 'anywhere'] as const
export type TextField = (typeof TEXT_FIELDS)[number]

export const TEXT_OPS = ['contains', 'not_contains', 'is', 'starts_with', 'ends_with'] as const
export type TextOp = (typeof TEXT_OPS)[number]

export type RuleCondition =
  | { field: TextField; op: TextOp; value: string }
  | { field: 'has_attachments'; value: boolean }
  /** Which mail account it came in through (null: none). */
  | { field: 'account'; value: number | null }
  /** A yes-or-no question a local AI model answers about the message. */
  | { field: 'ai'; question: string; model: string }

export type RuleAction =
  | { type: 'move'; folder: 'inbox' | 'archive' | 'junk' | 'trash' }
  /** Into one of your own folders. */
  | { type: 'move'; folder: 'custom'; customFolderId: number }
  | { type: 'mark_read' }
  /** Flag it (red, unless it's already flagged another color). */
  | { type: 'star' }
  /** Add one of your labels. */
  | { type: 'label'; labelId: number }

export const FIELD_NAMES: Record<RuleCondition['field'], string> = {
  from: 'From',
  to: 'To',
  cc: 'Cc',
  subject: 'Subject',
  body: 'Message text',
  anywhere: 'Anywhere',
  has_attachments: 'Has files',
  account: 'Account',
  ai: 'Local AI says yes to',
}

export const OP_NAMES: Record<TextOp, string> = {
  contains: 'contains',
  not_contains: "doesn't contain",
  is: 'is',
  starts_with: 'starts with',
  ends_with: 'ends with',
}

export const MOVE_FOLDERS: ('inbox' | 'archive' | 'junk' | 'trash')[] = [
  'inbox',
  'archive',
  'junk',
  'trash',
]

export const MAX_CONDITIONS = 10
export const MAX_ACTIONS = 5
export const MAX_AI_QUESTION = 500

/** What a rule looks at in a message. */
export type RuleSubject = {
  from: string
  to: string
  cc: string
  subject: string
  body: string
  hasAttachments: boolean
  accountId: number | null
}

export function matchesText(haystack: string, op: TextOp, needle: string) {
  const text = haystack.toLowerCase()
  const value = needle.trim().toLowerCase()
  switch (op) {
    case 'contains':
      return text.includes(value)
    case 'not_contains':
      return !text.includes(value)
    case 'is':
      return text.trim() === value
    case 'starts_with':
      return text.trimStart().startsWith(value)
    case 'ends_with':
      return text.trimEnd().endsWith(value)
  }
}

/**
 * Whether a rule matches a message. Plain conditions are checked first; a
 * question for the local AI (`ask`) only when it can still matter. Used by
 * the server as mail arrives, and by the app on mail only it can read.
 */
export async function ruleMatches(
  rule: { match: 'all' | 'any'; conditions: RuleCondition[] },
  subject: RuleSubject,
  ask: (condition: Extract<RuleCondition, { field: 'ai' }>) => Promise<boolean>
) {
  const isAi = (condition: RuleCondition) => condition.field === 'ai'
  const ordered = [...rule.conditions].sort((a, b) => Number(isAi(a)) - Number(isAi(b)))
  for (const condition of ordered) {
    const hit =
      condition.field === 'ai' ? await ask(condition) : conditionMatches(condition, subject)
    if (rule.match === 'all' && !hit) return false
    if (rule.match === 'any' && hit) return true
  }
  return rule.match === 'all'
}

function conditionMatches(
  condition: Exclude<RuleCondition, { field: 'ai' }>,
  subject: RuleSubject
) {
  switch (condition.field) {
    case 'has_attachments':
      return subject.hasAttachments === condition.value
    case 'account':
      return subject.accountId === condition.value
    case 'anywhere': {
      const texts = [subject.from, subject.to, subject.cc, subject.subject, subject.body]
      return condition.op === 'not_contains'
        ? texts.every((text) => matchesText(text, 'not_contains', condition.value))
        : texts.some((text) => matchesText(text, condition.op, condition.value))
    }
    default:
      return matchesText(subject[condition.field], condition.op, condition.value)
  }
}

/**
 * Checks a rule as the app sent it and returns it cleaned, or a message
 * saying what's wrong. Anything not listed above is refused.
 */
export function checkRule(input: {
  conditions: unknown
  actions: unknown
}): { conditions: RuleCondition[]; actions: RuleAction[] } | { error: string } {
  if (!Array.isArray(input.conditions) || !input.conditions.length) {
    return { error: 'Add at least one condition.' }
  }
  if (input.conditions.length > MAX_CONDITIONS) {
    return { error: `A rule can have ${MAX_CONDITIONS} conditions at most.` }
  }
  if (!Array.isArray(input.actions) || !input.actions.length) {
    return { error: 'Add at least one action.' }
  }
  if (input.actions.length > MAX_ACTIONS) {
    return { error: `A rule can have ${MAX_ACTIONS} actions at most.` }
  }

  const conditions: RuleCondition[] = []
  for (const raw of input.conditions as any[]) {
    const field = raw?.field
    if ((TEXT_FIELDS as readonly string[]).includes(field)) {
      if (!(TEXT_OPS as readonly string[]).includes(raw.op))
        return { error: 'Choose how to compare.' }
      const value = typeof raw.value === 'string' ? raw.value.trim() : ''
      if (!value)
        return { error: `Fill in what “${FIELD_NAMES[field as TextField]}” should match.` }
      if (value.length > 500) return { error: 'A condition can be 500 characters at most.' }
      conditions.push({ field, op: raw.op, value })
    } else if (field === 'has_attachments') {
      conditions.push({ field, value: Boolean(raw.value) })
    } else if (field === 'account') {
      const value = raw.value === null ? null : Number(raw.value)
      if (value !== null && !Number.isInteger(value)) return { error: 'Choose an account.' }
      conditions.push({ field, value })
    } else if (field === 'ai') {
      const question = typeof raw.question === 'string' ? raw.question.trim() : ''
      if (!question) return { error: 'Write the question for the local AI.' }
      if (question.length > MAX_AI_QUESTION) {
        return { error: `The question can be ${MAX_AI_QUESTION} characters at most.` }
      }
      if (typeof raw.model !== 'string' || !raw.model) return { error: 'Choose a local AI model.' }
      conditions.push({ field, question, model: raw.model })
    } else {
      return { error: 'That kind of condition isn’t available.' }
    }
  }

  const actions: RuleAction[] = []
  for (const raw of input.actions as any[]) {
    if (raw?.type === 'move') {
      if (raw.folder === 'custom') {
        const customFolderId = Number(raw.customFolderId)
        if (!Number.isInteger(customFolderId) || customFolderId < 1) {
          return { error: 'Choose a folder.' }
        }
        actions.push({ type: 'move', folder: 'custom', customFolderId })
        continue
      }
      if (!(MOVE_FOLDERS as string[]).includes(raw.folder)) return { error: 'Choose a folder.' }
      actions.push({ type: 'move', folder: raw.folder })
    } else if (raw?.type === 'mark_read' || raw?.type === 'star') {
      actions.push({ type: raw.type })
    } else if (raw?.type === 'label') {
      const labelId = Number(raw.labelId)
      if (!Number.isInteger(labelId) || labelId < 1) return { error: 'Choose a label.' }
      actions.push({ type: 'label', labelId })
    } else {
      return { error: 'That kind of action isn’t available.' }
    }
  }
  return { conditions, actions }
}

/** One line describing a rule, for lists. */
export function describeActions(
  actions: RuleAction[],
  folderNames: Record<Folder, string>,
  labelNames: Record<number, string> = {},
  customFolderNames: Record<number, string> = {}
) {
  return actions
    .map((action) => {
      if (action.type === 'move' && action.folder === 'custom') {
        return `move to ${customFolderNames[action.customFolderId] ?? 'a folder'}`
      }
      if (action.type === 'move') return `move to ${folderNames[action.folder]}`
      if (action.type === 'mark_read') return 'mark as read'
      if (action.type === 'label') return `label “${labelNames[action.labelId] ?? '?'}”`
      return 'flag'
    })
    .join(', ')
}
