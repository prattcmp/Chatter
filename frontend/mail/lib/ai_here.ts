/**
 * The local AI on this computer, in the desktop app: Qwen models that the
 * app's own mail engine runs (desktop/src/engine.ts, app/services/mail/local_ai.ts).
 *
 * It answers rules' yes-or-no questions about mail that only this person's
 * devices can read. The page opens a message and asks the engine, on the same
 * computer. The website and the iPhone have no such engine: what rules ask
 * about new Private mail waits for the desktop app (`sortWaiting`), up to 30
 * days.
 */
import { computed } from 'vue'
import { api } from '~/mail/lib/http'
import { appState } from '~/mail/lib/app_state'
import { inPrivate, privateMail } from '~/mail/lib/private_mail'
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
import { type RuleCondition, type RuleSubject, ruleMatches } from '@shared/mail/rules'
import { isVaultNumber } from '@shared/mail/vault/seal'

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

/** Mailboxes whose rules only the desktop app can ask it about. */
export const privateMailboxes = computed(() =>
  (appState.mail?.accounts ?? []).some(({ id }) => isVaultNumber(id))
)

/** This computer can run it, and has mail for it. */
export const aiHere = computed(
  () =>
    localMailOffered &&
    (appState.mail?.accounts ?? []).some(({ id }) => isVaultNumber(id) || isLocalId(id))
)

/** The Chatter server runs it, and fetches mail it can ask about. */
export const aiOnServer = computed(() => {
  const accounts = appState.mail?.accounts ?? []
  const fetches = accounts.some(({ id }) => !isVaultNumber(id) && !isLocalId(id))
  return Boolean(appState.ai?.enabled) && (fetches || !accounts.length)
})

/** Whether the local AI there can be asked about a message. */
export const readableAt = (home: 'server' | 'here', { id }: { id: number }) =>
  (isLocalId(id) || isVaultNumber(id)) === (home === 'here')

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
function askHere(subject: RuleSubject, question: string, model: string) {
  const { from, to, subject: line, body } = subject
  const email = Object.fromEntries(
    Object.entries({ from, to, subject: line, body }).map(([part, text]) => [
      part,
      text.slice(0, MAX_PART),
    ])
  )
  const path = `/api/mail/ai/models/${model}/ask`
  return localRequest<{ answer: boolean; ms: number }>(
    'POST',
    path,
    { question, email },
    ANSWER_WITHIN_MS
  )
}

/** For rules on Private mail (lib/private_mail.ts). */
export const answersHere = localMailOffered
  ? async ({ question, model }: AiQuestion, subject: RuleSubject) =>
      askHere(subject, question, model).then(({ answer }) => answer)
  : undefined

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
  if (isVaultNumber(id)) {
    const subject = await inPrivate(({ mail }) => mail.subjectOf(mail.find(id)[1]))
    return askHere(subject, question, model)
  }
  const [message] = await openInbox([id])
  if (!message) throw new Error('That message isn’t in your Inbox any more.')
  return askHere(subjectOf(message), question, model)
}

const subjectOf = (message: Omit<Opened, 'id'>): RuleSubject => ({
  from: formatAddressList(message.from ? [message.from] : []),
  to: formatAddressList(message.to),
  cc: formatAddressList(message.cc),
  subject: message.subject,
  body: message.text,
  hasAttachments: message.hasAttachments,
  accountId: message.mailAccountId,
})

/** Why it can't be asked about mail that's encrypted. */
export const ONLY_THE_DESKTOP_APP =
  'Your stored mail is encrypted, so only the Chatter app on your computer can ask AI about it.'

/** Whether a rule matches a message this device opened, with AI questions asked here. */
export function matchesHere(
  rule: { match: 'all' | 'any'; conditions: RuleCondition[] },
  message: Omit<Opened, 'id'>
) {
  const subject = subjectOf(message)
  return ruleMatches(rule, subject, async ({ question, model }) => {
    if (!localMailOffered) throw new Error(ONLY_THE_DESKTOP_APP)
    const { answer } = await askHere(subject, question, model)
    return answer
  })
}

/* --------------------------- Mail that waited for it -------------------------- */

let sorting: Promise<boolean> | null = null

/**
 * Asks about new Private mail that a rule has a question on, and does what the
 * rules say. Mail that came while this app was closed too, whichever device
 * brought it in. Says whether anything changed.
 */
export function sortWaiting() {
  sorting ??= sort().finally(() => (sorting = null))
  return sorting
}

async function sort() {
  const { here } = privateMail
  if (!localMailOffered || !here) return false
  const waiting = here.settings.waiting()
  if (!waiting.length || !(await downloadedHere().then(({ length }) => length))) return false
  let changed = false
  for (const { id } of waiting) {
    // Gone meanwhile: nothing to sort.
    changed = (await here.settings.sort(id).catch(() => false)) || changed
  }
  return changed
}
