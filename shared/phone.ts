import {
  type CountryCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from 'libphonenumber-js/min'

/**
 * Phone numbers, the same in the browser and on the server. Stored and
 * compared in E.164 (`+15551234567`), so one number written two ways is
 * still one person. The country code is required unless the caller says
 * which country a number without one belongs to.
 */

/**
 * Countries we text codes to, kept to these two for cost. Numbers elsewhere can't be added or written to.
 */
export const PHONE_COUNTRIES = ['US', 'CA'] as const
export type PhoneCountry = (typeof PHONE_COUNTRIES)[number]

/**
 * The country to assume for numbers typed without a country code, from a
 * two-letter code (Cloudflare's guess from the visitor's IP): the US if
 * it's missing or not a country ("XX" is unknown, "T1" is Tor).
 */
export function defaultPhoneCountry(code: string | undefined): CountryCode {
  return code && isSupportedCountry(code) ? code : 'US'
}

/**
 * `defaultCountry` lets a number without its country code count as that
 * country's: the US on /login, the visitor's own country in chat's "To:"
 * bar. Elsewhere the code is required.
 */
function parse(input: string, defaultCountry?: CountryCode) {
  const text = input.trim()
  const international = text.startsWith('+') || text.startsWith('00')
  if (!international && !defaultCountry) return null
  const parsed = international
    ? parsePhoneNumberFromString(text.replace(/^00/, '+'))
    : parsePhoneNumberFromString(text, defaultCountry)
  return parsed?.isValid() ? parsed : null
}

/** E.164 for a valid US or Canadian number, however it's punctuated, else null. */
export function normalizePhone(input: string, defaultCountry?: CountryCode): string | null {
  const parsed = parse(input, defaultCountry)
  return parsed && phoneCountry(parsed.number) ? parsed.number : null
}

/** Whether `input` is a real number, just in a country we can't text. */
export function isUnsupportedPhone(input: string, defaultCountry?: CountryCode) {
  const parsed = parse(input, defaultCountry)
  return Boolean(parsed && !phoneCountry(parsed.number))
}

/** 'US' or 'CA' for a number we can text, else null. */
export function phoneCountry(e164: string): PhoneCountry | null {
  const country = parsePhoneNumberFromString(e164)?.country
  return (PHONE_COUNTRIES as readonly string[]).includes(country ?? '')
    ? (country as PhoneCountry)
    : null
}

/** Whether `value` is already a normalized number (how recipients are stored). */
export function isE164(value: string) {
  return /^\+[1-9]\d{6,14}$/.test(value)
}

/** `+15551234567` → `+1 555 123 4567`, for showing people. */
export function formatPhone(e164: string) {
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164
}

/** Whether a recipient entry looks like an attempt at a phone number. */
export function looksLikePhone(input: string) {
  return /^[+0(]?[\d\s().-]{6,}$/.test(input.trim())
}
