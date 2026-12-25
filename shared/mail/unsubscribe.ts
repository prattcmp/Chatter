/**
 * A mailing list's List-Unsubscribe header (RFC 2369): one or more
 * addresses in angle brackets, a web page and/or an email address, e.g.
 *
 *   List-Unsubscribe: <https://example.com/unsub?u=1>, <mailto:leave@example.com?subject=stop>
 *
 * With List-Unsubscribe-Post: List-Unsubscribe=One-Click (RFC 8058), the
 * https address unsubscribes with one POST, no page to visit.
 */
export type UnsubscribeOptions = {
  /** A web address (https only). */
  web: string | null
  /** An email to send. */
  email: { address: string; subject: string; body: string } | null
}

export function parseListUnsubscribe(header: string | null | undefined): UnsubscribeOptions {
  const result: UnsubscribeOptions = { web: null, email: null }
  if (!header) return result
  for (const match of header.matchAll(/<([^>]+)>/g)) {
    const value = match[1].replace(/\s+/g, '')
    if (!result.web && /^https:\/\//i.test(value)) {
      try {
        result.web = new URL(value).toString()
      } catch {
        // Not an address.
      }
    } else if (!result.email && /^mailto:/i.test(value)) {
      const [target, query = ''] = value.slice(7).split('?')
      let address = ''
      try {
        address = decodeURIComponent(target).trim().toLowerCase()
      } catch {
        continue
      }
      if (!/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(address)) continue
      const params = new URLSearchParams(query)
      result.email = {
        address,
        subject: (params.get('subject') ?? 'unsubscribe').slice(0, 200),
        body: (params.get('body') ?? '').slice(0, 1000),
      }
    }
  }
  return result
}

/** Whether a message can be unsubscribed from here at all. */
export function canUnsubscribe(header: string | null | undefined) {
  const options = parseListUnsubscribe(header)
  return Boolean(options.web || options.email)
}
