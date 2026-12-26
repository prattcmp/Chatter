/**
 * The words a message is found by, and how a search box query is read, for
 * the search the desktop and phone apps run on the device itself
 * (frontend/lib/search_index.ts). The server's own search is a plain "text
 * appears somewhere" match (MessagesController.index); this one matches
 * words by how they start, which works without the whole text at hand.
 *
 * Kept here, with no browser or server code, so the tests can check it.
 */

/** A message's text is searched up to this many characters (the server sends no more). */
export const SEARCH_TEXT_LIMIT = 20_000

/** No message is found by more than this many different words. */
const MAX_TERMS = 4_000

/** Words longer than this are cut (long links, encoded junk). */
const MAX_WORD = 40

/**
 * Scripts written without spaces between words. Their runs are indexed as
 * overlapping pairs of characters, so a search for any two or more
 * characters finds them wherever they are.
 */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u

const WORD = /[\p{L}\p{N}]+/gu

/** Lower case, without accents ("Café" and "cafe" are the same word). */
export function fold(text: string) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
}

/** The words in some text, folded, in order (repeats kept). */
export function words(text: string): string[] {
  const out: string[] = []
  for (const match of fold(text).matchAll(WORD)) {
    const run = match[0]
    if (!UNSPACED.test(run)) {
      out.push(run.slice(0, MAX_WORD))
      continue
    }
    // Split the run where the script changes ("mail送信" → "mail", "送信").
    let piece = ''
    let pieceUnspaced = false
    const flush = () => {
      if (!piece) return
      if (!pieceUnspaced) out.push(piece.slice(0, MAX_WORD))
      else if (piece.length === 1) out.push(piece)
      else for (let i = 0; i < piece.length - 1; i++) out.push(piece.slice(i, i + 2))
      piece = ''
    }
    for (const char of run) {
      const unspaced = UNSPACED.test(char)
      if (piece && unspaced !== pieceUnspaced) flush()
      pieceUnspaced = unspaced
      piece += char
    }
    flush()
  }
  return out
}

export type IndexedAddress = { name?: string | null; address?: string | null }

/** What a message is indexed from (the server's search feed sends this). */
export type SearchSource = {
  folder: string
  /** The mail account it came to, if any. */
  mailAccountId?: number | null
  from: IndexedAddress | null
  to: IndexedAddress[]
  cc: IndexedAddress[]
  bcc: IndexedAddress[]
  subject: string
  text: string
  isRead: boolean
  isStarred: boolean
  hasAttachments: boolean
}

const addressText = (list: (IndexedAddress | null)[]) =>
  list
    .filter(Boolean)
    .map((a) => `${a!.name ?? ''} ${a!.address ?? ''}`)
    .join(' ')

/** The term for the mail account a message came to. No word typed starts with ":", so none finds it. */
export const accountTerm = (id: number) => `:account:${id}`

/**
 * Every term a message can be found by: its words (from anywhere), the
 * same words marked by where they are ("from:ada", "to:bob",
 * "subject:invoice"), its folder ("in:inbox"), its mail account (":account:5")
 * and its state ("is:unread", "is:starred", "has:attachment"). Field marks contain ":", which a word
 * never does, so they can't be confused with words.
 */
export function messageTerms(source: SearchSource): string[] {
  const terms = new Set<string>()
  const add = (prefix: string, text: string) => {
    for (const word of words(text)) {
      if (terms.size >= MAX_TERMS) return
      terms.add(prefix + word)
    }
  }
  const from = addressText([source.from])
  const to = addressText([...source.to, ...source.cc, ...source.bcc])
  add('from:', from)
  add('to:', to)
  add('subject:', source.subject)
  add('', `${from} ${to} ${source.subject}`)
  add('', source.text.slice(0, SEARCH_TEXT_LIMIT))

  terms.add(`in:${source.folder}`)
  if (source.mailAccountId) terms.add(accountTerm(source.mailAccountId))
  terms.add(source.isRead ? 'is:read' : 'is:unread')
  if (source.isStarred) terms.add('is:starred')
  if (source.hasAttachments) terms.add('has:attachment')
  return [...terms]
}

/**
 * One part of a query: a term to match, and whether it must be a whole
 * term (`exact`) or may be the start of one. A one-letter word must be
 * whole; otherwise "a" would match nearly everything.
 */
export type QueryTerm = { term: string; exact: boolean }

export type ParsedQuery = {
  /** Every one of these must match. */
  include: QueryTerm[]
  /** None of these may match ("-word"). */
  exclude: QueryTerm[]
}

const FIELDS: Record<string, string> = {
  from: 'from:',
  to: 'to:',
  cc: 'to:',
  bcc: 'to:',
  subject: 'subject:',
}

const STATES: Record<string, string> = {
  'is:unread': 'is:unread',
  'is:read': 'is:read',
  'is:starred': 'is:starred',
  'is:flagged': 'is:starred',
  'has:attachment': 'has:attachment',
  'has:attachments': 'has:attachment',
  'has:file': 'has:attachment',
  'has:files': 'has:attachment',
}

/**
 * Reads what was typed in the search box: words ("invoice march"), quoted
 * words ("\"march invoice\"", matched as words), `from:`, `to:`, `cc:`,
 * `subject:` with a word or a quoted phrase after them, `is:unread`,
 * `is:read`, `is:starred`, `has:attachment`, and a leading `-` to leave
 * matches out.
 */
export function parseQuery(query: string): ParsedQuery {
  const include: QueryTerm[] = []
  const exclude: QueryTerm[] = []
  const pattern = /(-?)(?:([a-z]+):)?(?:"([^"]*)"?|(\S+))/giu
  for (const match of query.matchAll(pattern)) {
    const [, minus, rawField, quoted, bare] = match
    const target = minus ? exclude : include
    const field = rawField?.toLowerCase()
    const value = quoted ?? bare ?? ''

    if (field && STATES[`${field}:${value.toLowerCase()}`]) {
      target.push({ term: STATES[`${field}:${value.toLowerCase()}`], exact: true })
      continue
    }
    // An unknown "word:" is just words ("re:" → "re").
    const prefix = field && FIELDS[field] ? FIELDS[field] : ''
    const text = field && !FIELDS[field] ? `${rawField} ${value}` : value
    const found = words(text)
    for (const word of found) {
      // A typed word may be cut short, so it matches the start of a word;
      // one letter (not a character like 東) must be the whole word.
      const exact = [...word].length === 1 && !UNSPACED.test(word)
      target.push({ term: prefix + word, exact })
    }
  }
  return { include, exclude }
}

/** Whether a query asks for anything at all. */
export const isEmptyQuery = (query: ParsedQuery) =>
  query.include.length === 0 && query.exclude.length === 0
