import { normalizeEmail, phonePasswordId } from './e2ee/password.js'
import { normalizePhone } from './phone.js'

/**
 * The password id (see e2ee/password.ts) for the email or phone number
 * someone says they signed up with, or null if it's neither (yet). Numbers
 * can leave out the country code, as on /login.
 */
export function typedPasswordId(text: string): string | null {
  const typed = text.trim()
  if (typed.includes('@')) return /^[^\s@]+@[^\s@]+$/.test(typed) ? normalizeEmail(typed) : null
  const phone = normalizePhone(typed, 'US')
  return phone && phonePasswordId(phone)
}
