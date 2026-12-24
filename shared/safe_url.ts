/**
 * The last check before an address from a message, a peer or the server
 * reaches an href, a src or window.location. Each one trusts nothing about
 * where the value came from, so a bug further up (in the link finder, the
 * protocol checks or a server response) still can't put `javascript:`,
 * `data:` or another scheme in front of someone.
 */

/** Schemes a link may open. Anything else (javascript:, data:, vbscript:, file:...) is refused. */
const LINK_SCHEMES = new Set(['https:', 'http:'])

/**
 * Whitespace, control and invisible formatting characters. Browsers quietly
 * drop tabs and line breaks from addresses ("java\tscript:" opens as
 * "javascript:", "/\t/example.com" as "//example.com"), and invisible
 * characters can make an address look like it goes somewhere it doesn't.
 * No address we make has any of them.
 */
const HIDDEN = /[\s\p{Cc}\p{Cf}]/u

export const hasHiddenCharacters = (value: string) => HIDDEN.test(value)

/**
 * The address to put in a link's href, or undefined to show the text
 * plainly. It must be a whole http(s) address with a host and no user name
 * or password. Mixed case, entities and percent-encoding don't get past it:
 * the scheme is read the way the browser reads it, by the URL parser.
 */
export function safeHref(value: unknown): string | undefined {
  if (typeof value !== 'string' || HIDDEN.test(value)) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return undefined
  }
  if (!LINK_SCHEMES.has(url.protocol)) return undefined
  if (!url.hostname || url.username || url.password) return undefined
  return url.href
}

/**
 * `next` if it's a path on this site ("/chats?x=1"), or null. A path that
 * a browser would read as another site ("//example.com", "/\example.com",
 * "/\t/example.com") isn't one.
 */
export function safeAppPath(next: unknown): string | null {
  if (typeof next !== 'string' || HIDDEN.test(next)) return null
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return null
  return next
}

/** Image types a photo or preview may be shown as. Never SVG, which can carry script. */
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

/**
 * A data: address for an `<img>` from base64 (standard or URL-safe), or
 * undefined if the type isn't a plain picture or the data isn't base64.
 */
export function imageDataUrl(mime: unknown, base64: unknown): string | undefined {
  if (typeof mime !== 'string' || !IMAGE_TYPES.has(mime)) return undefined
  if (typeof base64 !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(base64)) return undefined
  return `data:${mime};base64,${base64.replace(/-/g, '+').replace(/_/g, '/')}`
}
