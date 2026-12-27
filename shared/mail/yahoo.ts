/**
 * Yahoo Mail with an app password: a password Yahoo makes for one app, which
 * its owner can delete there. The servers are Yahoo's, never typed. The same
 * for the server's sign-in (YahooMailService) and for a device's.
 */
import { OAUTH_PROVIDERS } from './oauth_providers.js'

/** Whether a mail server is Yahoo's. */
export const isYahooServer = (host: string | null | undefined) =>
  host === OAUTH_PROVIDERS.yahoo.imap.host || /(^|\.)mail\.yahoo\.com$/i.test(host ?? '')

/** Why an address can't be Yahoo Mail's, or null. */
export const notYahoo = (address: string) =>
  /@yahoo\.co\.jp$/i.test(address.trim())
    ? 'Yahoo! JAPAN is a separate service with its own mail servers. Go back and choose “Another provider”.'
    : null

/** Yahoo shows it in groups of four, and copying takes the spaces along. */
export const appPassword = (typed: string) => typed.replace(/\s+/g, '')

export const NOT_ACCEPTED =
  'Yahoo didn’t accept that address and app password. Your usual Yahoo password doesn’t work here: make an app password at Yahoo and paste it in.'

/** How a device signs in. */
export const yahooAccess = (address: string, typed: string) => {
  const { imap: incoming, smtp: outgoing } = OAUTH_PROVIDERS.yahoo
  return { incoming, outgoing, login: { user: address.trim(), password: appPassword(typed) } }
}
