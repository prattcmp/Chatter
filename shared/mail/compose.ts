import type { Address } from './addresses.js'

/**
 * Starting a reply or forward: the subject with one Re: or Fwd:, and the
 * original quoted below. Shared so the server's replies (tests, API) and
 * the app's composer agree.
 */
export type Original = {
  subject: string
  from: Address | null
  to: Address[]
  cc: Address[]
  replyTo: Address[]
  date: string
  textBody: string
}

export function replySubject(subject: string) {
  return /^re:/i.test(subject.trim()) ? subject.trim() : `Re: ${subject.trim()}`
}

export function forwardSubject(subject: string) {
  return /^(fwd?|fw):/i.test(subject.trim()) ? subject.trim() : `Fwd: ${subject.trim()}`
}

function who(address: Address | null) {
  if (!address) return 'someone'
  return address.name ? `${address.name} <${address.address}>` : address.address
}

export function quote(original: Original) {
  const when = new Date(original.date).toUTCString()
  const quoted = original.textBody
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return `\n\nOn ${when}, ${who(original.from)} wrote:\n${quoted}`
}

export function forwarded(original: Original) {
  return [
    '',
    '',
    '---------- Forwarded message ----------',
    `From: ${who(original.from)}`,
    `Date: ${new Date(original.date).toUTCString()}`,
    `Subject: ${original.subject}`,
    `To: ${original.to.map(who).join(', ')}`,
    '',
    original.textBody,
  ].join('\n')
}

/**
 * Who a reply goes to: the Reply-To if the sender set one, otherwise the
 * sender. Reply all adds everyone else on To and Cc, except the replier.
 */
export function replyRecipients(original: Original, me: string | string[], all: boolean) {
  const mine = [me].flat().map((address) => address.toLowerCase())
  const first = original.replyTo.length ? original.replyTo : original.from ? [original.from] : []
  const seen = new Set<string>(mine)
  const take = (list: Address[]) =>
    list.filter((entry) => {
      const key = entry.address.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  let to = take(first)
  // Replying to your own sent message goes back to whoever it was sent to.
  if (!to.length && original.from && mine.includes(original.from.address.toLowerCase())) {
    to = take(original.to)
  }
  const cc = all ? take([...original.to, ...original.cc]) : []
  return { to, cc }
}

/** A signature goes below what you write, above any quote, after the usual "-- " line. */
export function withSignature(body: string, signature: string | null | undefined) {
  if (!signature?.trim()) return body
  return `\n\n-- \n${signature.trim()}${body}`
}
