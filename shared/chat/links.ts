/**
 * Web links in message text: finding them, and the preview a sender may
 * attach to one.
 *
 * Previews are made by the sender's own device while writing (the iOS app
 * fetches the page natively) and travel inside the encrypted message, so
 * neither our server nor the people reading ever contact the linked site.
 */

export type TextPart = { text: string } | { text: string; href: string }

/**
 * Bare names like "example.com" become links only with one of these
 * endings, so "notes.txt" or "v1.2" stay text. With https:// or www. any
 * ending works.
 */
const BARE_TLDS =
  'com|org|net|io|dev|app|co|ai|gov|edu|me|info|biz|tv|xyz|us|uk|ca|au|de|fr|nl|eu|es|it|ch|se|no|jp|in|be|at|nz|ie'

/**
 * Not after a letter, "@", "." or "/", so e-mail addresses and paths stay text.
 * Links end at spaces, quotes, angle brackets and invisible formatting
 * characters (\p{Cf}, such as right-to-left overrides): those could make a
 * link look like it goes somewhere it doesn't.
 */
const LINK = new RegExp(
  String.raw`(?<![\p{L}\p{N}@./_-])(?:https?:\/\/[^\s<>"\p{Cf}]+|www\.[^\s<>"\p{Cf}]+|(?:[a-z0-9-]+\.)+(?:${BARE_TLDS})(?![\p{L}\p{N}_-])(?:[/?#][^\s<>"\p{Cf}]*)?)`,
  'giu'
)

/** Characters that end a sentence more often than they end a link. */
const TRAILING = /[.,;:!?'"*_~]+$/

/** Drops trailing punctuation, and closing brackets nothing in the link opened. */
function trim(candidate: string) {
  let link = candidate
  for (;;) {
    const before = link
    link = link.replace(TRAILING, '')
    for (const [open, close] of ['()', '[]', '{}']) {
      if (link.endsWith(close) && count(link, open) < count(link, close)) link = link.slice(0, -1)
    }
    if (link === before) return link
  }
}

const count = (text: string, char: string) => text.split(char).length - 1

/** The address to open, or null if `text` isn't a web link we'd follow. */
export function linkHref(text: string) {
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`
  try {
    const url = new URL(withScheme)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!url.hostname.includes('.') || url.username || url.password) return null
    return url.href
  } catch {
    return null
  }
}

/** Splits message text into plain runs and links, in order. */
export function linkify(body: string): TextPart[] {
  const parts: TextPart[] = []
  let last = 0
  for (const match of body.matchAll(LINK)) {
    const text = trim(match[0])
    const href = text && linkHref(text)
    if (!href) continue
    if (match.index > last) parts.push({ text: body.slice(last, match.index) })
    // A host in another script (or with look-alike letters) is shown the way
    // the browser will open it, xn--..., so it can't pass for another site.
    parts.push({ text: new URL(href).hostname.includes('xn--') ? href : text, href })
    last = match.index + text.length
  }
  if (last < body.length) parts.push({ text: body.slice(last) })
  return parts
}

/** The first link in `body`, as written there. */
export function firstLink(body: string) {
  for (const part of linkify(body)) if ('href' in part) return part.text
  return null
}

/** What a sender's device found at a link in their message. */
export type LinkPreview = {
  /** The link as written in the message, so the card can't point elsewhere. */
  url: string
  title: string
  /** A small JPEG, base64. */
  thumb?: string
}

export const MAX_PREVIEW_TITLE = 200
/** Keeps a message with its preview well inside one envelope. */
export const MAX_PREVIEW_THUMB = 24_000

const cleanTitle = (title: string) =>
  [
    ...title
      .normalize('NFKC')
      .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, MAX_PREVIEW_TITLE)
    .join('')
    .trim()

/**
 * A preview from someone else's message, or null if it isn't one we'll
 * show. It's dropped rather than rejecting the message: the text still
 * counts. Its link must be one the message shows.
 */
export function checkPreview(value: any, body: string): LinkPreview | null {
  if (!value || typeof value !== 'object') return null
  const { url, title, thumb } = value
  if (typeof url !== 'string' || typeof title !== 'string') return null
  if (!linkify(body).some((part) => 'href' in part && part.text === url)) return null
  const cleaned = cleanTitle(title)
  if (!cleaned) return null
  const preview: LinkPreview = { url, title: cleaned }
  if (
    typeof thumb === 'string' &&
    thumb.length <= MAX_PREVIEW_THUMB &&
    /^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(thumb)
  ) {
    preview.thumb = thumb
  }
  return preview
}

/**
 * A preview the sender's device may still be fetching: a message sent
 * before its preview is ready waits for it (see `previewQueue`).
 */
export type PendingPreview = LinkPreview | Promise<LinkPreview | null>

/** How long a sent message waits for its preview before going without it. */
export const PREVIEW_WAIT_MS = 5000

/**
 * The preview once it's ready, or undefined if there's none, the fetch
 * fails, or it takes longer than `ms`. Never throws: the text still goes.
 */
export async function settlePreview(
  pending: PendingPreview | undefined,
  ms = PREVIEW_WAIT_MS
): Promise<LinkPreview | undefined> {
  if (!pending) return undefined
  if (!(pending instanceof Promise)) return pending
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))
  try {
    return (await Promise.race([pending.catch(() => null), late])) ?? undefined
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Lines up a chat's outgoing texts: each one's preview is settled only
 * after those sent before it, so a text waiting for its preview holds back
 * the ones typed after it rather than arriving after them.
 */
export function previewQueue(ms = PREVIEW_WAIT_MS) {
  let last: Promise<unknown> = Promise.resolve()
  return (pending: PendingPreview | undefined): Promise<LinkPreview | undefined> => {
    const ready = last.then(() => settlePreview(pending, ms))
    last = ready
    return ready
  }
}
