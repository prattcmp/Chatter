/**
 * Gmail with an app password: what's left when signing in with Google
 * doesn't work (the server has no Google app, Google or an admin blocked it,
 * or it signed Chatter out). Google takes only an OAuth token or an app
 * password at its mail servers, never the usual password, and it makes app
 * passwords only for accounts with 2-Step Verification.
 *
 * The mailbox is a plain IMAP one at Gmail's servers (provider `imap`), so
 * everything else treats it like any other; signing in with Google later
 * turns it into a Gmail one (MailOAuthService.existing). The same for the
 * server's sign-in (GmailMailService) and for a device's.
 */
import { OAUTH_PROVIDERS } from './oauth_providers.js'

/** Whether a mail server is Gmail's. */
export const isGmailServer = (host: string | null | undefined) =>
  host === OAUTH_PROVIDERS.google.imap.host || /(^|\.)(gmail|googlemail)\.com$/i.test(host ?? '')

/**
 * Why an address can't be a Google one, or null. Google Workspace addresses
 * are on any domain, so only other big providers' are turned away.
 */
export const notGmail = (address: string) =>
  /@(yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|proton|protonmail|pm|aol)\.[a-z.]+$/i.test(
    address.trim()
  )
    ? 'That address isn’t at Google. Go back and choose its provider, or “Another provider”.'
    : null

/** Google shows it in four groups of four, and copying takes the spaces along. */
export const appPassword = (typed: string) => typed.replace(/\s+/g, '')

export const NOT_ACCEPTED =
  'Google didn’t accept that address and app password. Your usual Google password doesn’t work here: turn on 2-Step Verification, make an app password at Google and paste it in.'

/** How a device signs in, and how the server's account is set up. */
export const gmailAccess = (address: string, typed: string) => {
  const { imap: incoming, smtp: outgoing } = OAUTH_PROVIDERS.google
  return { incoming, outgoing, login: { user: address.trim(), password: appPassword(typed) } }
}

/** Where Google makes app passwords, and its help page for when there's no such page. */
export const APP_PASSWORDS_PAGE = 'https://myaccount.google.com/apppasswords'
export const APP_PASSWORDS_HELP = 'https://support.google.com/accounts/answer/185833'
