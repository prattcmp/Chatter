/**
 * Starting and changing a draft: what a reply or a forward begins with, who
 * it's from, and what the form's fields make of it. The same on the server
 * (DraftsController) and on a person's own devices (shared/mail/private).
 */
import { type Address, parseAddressList } from './addresses.js'
import {
  type Original,
  forwardSubject,
  forwarded,
  quote,
  replyRecipients,
  replySubject,
} from './compose.js'
import { composedHtmlToText, sanitizeComposedHtml, snippetOf } from './message_html.js'

export type ReplyMode = 'reply' | 'replyAll' | 'forward'

export type DraftText = {
  to: Address[]
  cc: Address[]
  bcc: Address[]
  subject: string
  textBody: string
  htmlBody: string | null
  snippet: string
  inReplyTo: string | null
  references: string | null
}

export type DraftFields = {
  to?: string | null
  cc?: string | null
  bcc?: string | null
  subject?: string | null
  body?: string | null
  html?: string | null
}

export type FieldError = { field: string; message: string }

/** Fills in a new draft as an answer to a message, or to pass it on. `own`: the person's addresses. */
export function startFrom(
  draft: DraftText,
  original: Original & { messageId: string | null; references: string | null },
  mode: ReplyMode,
  own: string[]
) {
  if (mode === 'forward') {
    draft.subject = forwardSubject(original.subject)
    draft.textBody = forwarded(original)
    return
  }
  const { to, cc } = replyRecipients(original, own, mode === 'replyAll')
  draft.to = to
  draft.cc = cc
  draft.subject = replySubject(original.subject)
  draft.textBody = quote(original)
  draft.inReplyTo = original.messageId
  draft.references = [original.references, original.messageId].filter(Boolean).join(' ') || null
}

/** Copies the form onto the draft. Returns errors for addresses it can't read. */
export function applyFields(draft: DraftText, input: DraftFields): FieldError[] {
  const errors: FieldError[] = []
  for (const field of ['to', 'cc', 'bcc'] as const) {
    const value = input[field]
    if (value === undefined) continue
    const { addresses, invalid } = parseAddressList(value ?? '')
    if (invalid.length) errors.push({ field, message: `Check this address: ${invalid[0]}` })
    else draft[field] = addresses
  }
  if (input.subject !== undefined) draft.subject = input.subject ?? ''
  if (input.html !== undefined) {
    draft.htmlBody = sanitizeComposedHtml(input.html ?? '')
    draft.textBody = composedHtmlToText(draft.htmlBody)
    draft.snippet = snippetOf(draft.textBody)
  } else if (input.body !== undefined) {
    // Plain text (older apps, the API): sent as text, with no formatting.
    draft.textBody = input.body ?? ''
    draft.htmlBody = null
    draft.snippet = snippetOf(draft.textBody)
  }
  return errors
}

type Sender = { id: number; isDefault: boolean; canSend: boolean }

/** Who a new draft is from: the mailbox the original came to, else the default one. */
export function senderFor<S extends Sender>(accounts: S[], cameTo: number | null | undefined) {
  return (
    accounts.find((account) => account.id === cameTo) ??
    accounts.find((account) => account.isDefault && account.canSend) ??
    accounts.find((account) => account.canSend) ??
    null
  )
}
