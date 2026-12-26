/**
 * The local AI on this computer, in the desktop app: Qwen models that the
 * app's own mail engine runs (desktop/src/engine.ts, app/services/mail/local_ai.ts).
 *
 * It answers rules' yes-or-no questions about mail that only this person's
 * devices can read. The page opens a message and asks the engine, on the same
 * computer. The Chatter server only hears which rules matched. The website and
 * the iPhone have no such engine: what their rules ask waits for the desktop
 * app (`sortWaiting`), up to 30 days.
 */
import { computed } from 'vue'
import { api } from '~/mail/lib/http'
import { appState } from '~/mail/lib/app_state'
import { deviceMailboxes, mailLock } from '~/mail/lib/encryption_state'
import {
  engineId,
  isLocalId,
  local,
  localMailInUse,
  localMailOffered,
  localRequest,
} from '~/mail/lib/local_engine'
import type { AiModel } from '~/mail/lib/mail'
import { openWithText } from '~/mail/lib/sealed'
import { formatAddressList, type Address } from '@shared/mail/addresses'
import { ruleMatches, type RuleCondition } from '@shared/mail/rules'

export type AiInfo = {
  enabled: boolean
  downloadsAllowed: boolean
  runtime: boolean
  models: AiModel[]
}

type AiQuestion = Extract<RuleCondition, { field: 'ai' }>

/** What a rule looks at, as this device opened it. */
type Opened = {
  id: number
  from: Address | null
  to: Address[]
  cc: Address[]
  subject: string
  text: string
  hasAttachments: boolean
  mailAccountId: number | null
}

/* ----------------------------- Where it can run ---------------------------- */

const isPrivate = (id: number) => deviceMailboxes.value.has(id)

/** Mailboxes whose rules only the desktop app can ask it about. */
export const privateMailboxes = computed(() =>
  (appState.mail?.accounts ?? []).some(({ id }) => isPrivate(id))
)

/** This computer can run it, and has mail for it. */
export const aiHere = computed(
  () =>
    localMailOffered &&
    (appState.mail?.accounts ?? []).some(({ id }) => isPrivate(id) || isLocalId(id))
)

/** The Chatter server runs it, and fetches mail it can ask about. */
export const aiOnServer = computed(() => {
  const accounts = appState.mail?.accounts ?? []
  const fetches = accounts.some(({ id }) => !isPrivate(id) && !isLocalId(id))
  return Boolean(appState.ai?.enabled) && (fetches || !accounts.length)
})

/** Whether the local AI there can be asked about a message. */
export const readableAt = (
  home: 'server' | 'here',
  { id, mailAccountId }: { id: number; mailAccountId: number | null }
) => (isLocalId(id) || isPrivate(mailAccountId ?? 0)) === (home === 'here')

/* --------------------------------- Models --------------------------------- */

/** An answer can take a while on an older computer: the model loads first. */
const ANSWER_WITHIN_MS = 5 * 60_000

/** What's here, without starting the engine for it: null until it's been used. */
export async function modelsHere(): Promise<AiInfo | null> {
  if (!localMailOffered || !(await localMailInUse())) return null
  return local.get<AiInfo>('/api/mail/ai/models')
}

/** The models a question can be put to here. */
async function downloadedHere() {
  const info = await modelsHere().catch(() => null)
  return info?.runtime ? info.models.filter((m) => m.downloaded).map((m) => m.key) : []
}

/** As much of a message as the engine takes. The model reads less. */
const MAX_PART = 10_000

/** Asks about a message this device opened. */
export async function askHere(message: Omit<Opened, 'id'>, question: string, model: string) {
  const email = {
    from: formatAddressList(message.from ? [message.from] : []),
    to: formatAddressList(message.to),
    subject: message.subject,
    body: message.text,
  }
  return localRequest<{ answer: boolean; ms: number }>(
    'POST',
    `/api/mail/ai/models/${model}/ask`,
    {
      question,
      email: Object.fromEntries(
        Object.entries(email).map(([part, text]) => [part, text.slice(0, MAX_PART)])
      ),
    },
    ANSWER_WITHIN_MS
  )
}

/** Messages in the Inbox, opened with their text. */
const openInbox = async (ids: number[]) => {
  const { messages } = await api.get<{ messages: Opened[] }>(
    `/api/mail/rules/inbox?ids=${ids.join()}`
  )
  return openWithText(messages)
}

/** Tries a question on one Inbox message. */
export async function tryHere(id: number, question: string, model: string) {
  if (isLocalId(id)) {
    const body = { question, messageId: engineId(id) }
    const path = `/api/mail/ai/models/${model}/try`
    return localRequest<{ answer: boolean; ms: number }>('POST', path, body, ANSWER_WITHIN_MS)
  }
  const [message] = await openInbox([id])
  if (!message) throw new Error('That message isn’t in your Inbox any more.')
  return askHere(message, question, model)
}

/** Why it can't be asked about mail that's encrypted. */
export const ONLY_THE_DESKTOP_APP =
  'Your stored mail is encrypted, so only the Chatter app on your computer can ask AI about it.'

/** Whether a rule matches a message this device opened, with AI questions asked here. */
export function matchesHere(
  rule: { match: 'all' | 'any'; conditions: RuleCondition[] },
  message: Omit<Opened, 'id'>
) {
  return ruleMatches(
    rule,
    {
      from: formatAddressList(message.from ? [message.from] : []),
      to: formatAddressList(message.to),
      cc: formatAddressList(message.cc),
      subject: message.subject,
      body: message.text,
      hasAttachments: message.hasAttachments,
      accountId: message.mailAccountId,
    },
    async ({ question, model }) => {
      if (!localMailOffered) throw new Error(ONLY_THE_DESKTOP_APP)
      const { answer } = await askHere(message, question, model)
      return answer
    }
  )
}

/* --------------------------- Mail that waited for it -------------------------- */

type SavedRule = {
  id: number
  enabled: boolean
  match: 'all' | 'any'
  conditions: RuleCondition[]
  stopProcessing: boolean
}

/** As many at once as the server gives with their text. */
const AT_ONCE = 50

let sorting: Promise<boolean> | null = null

/**
 * Asks about new mail that a rule has a question on, and has the server do
 * what the rules say. Mail that came while this app was closed too, whichever
 * device brought it in. Says whether anything changed.
 */
export function sortWaiting() {
  sorting ??= sort().finally(() => (sorting = null))
  return sorting
}

async function sort() {
  if (!aiHere.value || mailLock.value !== 'ready') return false
  const models = await downloadedHere()
  if (!models.length) return false
  const { waiting } = await api.get<{ waiting: { id: number; rules: number[] }[] }>(
    '/api/mail/rules/waiting'
  )
  if (!waiting.length) return false

  const { rules } = await api.get<{ rules: SavedRule[] }>('/api/mail/rules')
  const byId = new Map(rules.map((rule) => [rule.id, rule]))
  const asked = (rule: SavedRule) =>
    rule.conditions.filter((condition): condition is AiQuestion => condition.field === 'ai')
  // A rule whose model isn't downloaded here goes on waiting. One that's gone or off doesn't.
  const canCheck = (id: number) => {
    const rule = byId.get(id)
    return !rule?.enabled || asked(rule).every(({ model }) => models.includes(model))
  }
  const ready = waiting.filter(({ rules: ids }) => ids.some(canCheck))

  let changed = false
  for (let from = 0; from < ready.length; from += AT_ONCE) {
    const some = ready.slice(from, from + AT_ONCE)
    const opened = await openInbox(some.map(({ id }) => id))
    const messages = new Map(opened.map((message) => [message.id, message]))
    for (const { id, rules: ids } of some) {
      const message = messages.get(id)
      if (!message) continue
      const checked: number[] = []
      const matched: number[] = []
      for (const ruleId of ids.filter(canCheck)) {
        const rule = byId.get(ruleId)
        if (rule?.enabled) {
          // Trouble with the model: it's asked again next time.
          const matches = await matchesHere(rule, message).catch(() => null)
          if (matches === null) continue
          if (matches) matched.push(ruleId)
          if (matches && rule.stopProcessing) {
            // Those below it aren't run on this message.
            checked.push(...ids.slice(ids.indexOf(ruleId)))
            break
          }
        }
        checked.push(ruleId)
      }
      if (!checked.length) continue
      const settled = await api.post<{ changed: boolean }>(`/api/mail/rules/waiting/${id}`, {
        checked,
        matched,
      })
      changed ||= settled.changed
    }
  }
  return changed
}
