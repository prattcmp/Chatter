/**
 * Paying someone with Venmo, from a chat. Chatter only fills in a payment
 * and opens Venmo with it: the person confirms it there, and nothing comes
 * back, so we never know (or say) whether it went through.
 *
 * Venmo documents neither address below; other apps use them and they can
 * change. They're only built here, so that's the one place to fix.
 */
import { isE164, looksLikePhone, normalizePhone } from './phone.js'
import { isUsernameAddress } from './username.js'

/** Venmo's own limit. It also refuses a payment without a note. */
export const VENMO_NOTE_MAX = 280

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/
/** No commas in any recipient: Venmo reads them as a list of people. */
const VENMO_USERNAME = /^[A-Za-z0-9_-]{5,30}$/
/** Up to $99,999.99, to catch a slip. Venmo has lower limits of its own. */
const MAX_CENTS = 9_999_999

/**
 * Which of someone's addresses to pay: their phone number, else their email.
 * Never a Chatter username, which could be someone else's on Venmo.
 */
export function addressToPay(addresses: string[]): string | null {
  return (
    addresses.find(isE164) ?? addresses.find((a) => !isUsernameAddress(a) && EMAIL.test(a)) ?? null
  )
}

/**
 * A phone number (E.164), an email or a Venmo username (without its @), from
 * what was typed; null if it's none of them.
 */
export function venmoRecipient(input: string): string | null {
  const typed = input.trim()
  const phone = normalizePhone(typed, 'US')
  if (phone) return phone
  // A number with a digit missing isn't a username.
  if (looksLikePhone(typed)) return null
  if (EMAIL.test(typed) && !isUsernameAddress(typed)) return typed.toLowerCase()
  const username = typed.replace(/^@/, '')
  return VENMO_USERNAME.test(username) ? username : null
}

/**
 * An amount as Venmo takes it ("12.50"), from what was typed; null unless
 * it's clearly one, above zero. iPhones set to some regions only offer a
 * decimal comma, so "12,50" counts, while "1,250" is over a thousand.
 */
export function venmoAmount(input: string): string | null {
  const typed = input.trim().replace(/^\$\s*/, '')
  const [, whole, cents = ''] =
    /^(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d{0,2}))?$/.exec(typed) ??
    /^(\d*),(\d{0,2})$/.exec(typed) ??
    []
  if (whole === undefined) return null
  const total = Number(whole.replaceAll(',', '')) * 100 + Number(cents.padEnd(2, '0'))
  if (total <= 0 || total > MAX_CENTS) return null
  return `${Math.floor(total / 100)}.${String(total % 100).padStart(2, '0')}`
}

export type VenmoPayment = {
  /** From `venmoRecipient`. */
  recipient: string
  /** From `venmoAmount`. */
  amount: string
  note: string
}

/** The same payment for the Venmo app, and for its website where there's no app. */
export function venmoLinks({ recipient, amount, note }: VenmoPayment) {
  const query = [
    'txn=pay',
    // Numbers go without +1: a + is easily read back as a space.
    `recipients=${encodeURIComponent(recipient.replace(/^\+1(?=\d{10}$)/, ''))}`,
    `amount=${encodeURIComponent(amount)}`,
    // Not URLSearchParams, whose + for a space would show up in the note.
    `note=${encodeURIComponent(note)}`,
  ].join('&')
  return {
    app: `venmo://paycharge?${query}`,
    web: `https://account.venmo.com/pay?${query}`,
  }
}
