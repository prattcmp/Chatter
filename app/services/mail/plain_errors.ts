/**
 * What to tell a person when a mail server, or the download of an AI model,
 * goes wrong: what happened and what to try, without error codes or the
 * names of settings. The original error goes in the log where it's caught.
 */

import { BridgeNotRunning } from '#services/mail/proton_mail/bridge_process'
import { BlockedAddressError } from '#services/public_net'
import { isGmailServer } from '#shared/mail/gmail'

type MailError = Error & {
  code?: string
  /** imapflow: the login was refused. */
  authenticationFailed?: boolean
  /** imapflow: what the server said. */
  responseText?: string
  /** nodemailer: what the server said, and its status. imapflow: also false (nothing), or its parsed reply. */
  response?: unknown
  responseCode?: number
}

const CERTIFICATE =
  /CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET)|ERR_TLS|SSL|EPROTO|wrong version number|unknown protocol/i

/** The server's own words, without the status numbers in front ("550 5.1.1 No such user"). */
function serverSaid(e: MailError) {
  const said = e.responseText || e.response
  return (typeof said === 'string' ? said : '')
    .replace(/^\d{3}[ -](\d\.\d+\.\d+\s+)?/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

/** The same for Proton Mail, whose servers are Proton Mail Bridge's: nobody can change those. */
function bridgeProblem(e: MailError) {
  if (e.authenticationFailed || e.code === 'EAUTH') {
    return 'Proton signed Chatter out. Sign in to Proton again in Settings → Email → Accounts.'
  }
  const said = serverSaid(e)
  if (said) return `Proton Mail Bridge said: ${said}`
  if (e instanceof BridgeNotRunning || /ECONNREFUSED/.test(`${e.code} ${e.message}`)) {
    return 'Proton Mail Bridge isn’t running on the Chatter server right now. This goes on once it is.'
  }
  return 'Proton Mail Bridge had a problem. Try again in a moment.'
}

/** Why a mail server couldn't be used. `kind` names it as Settings → Email → Accounts does. */
export function mailServerProblem(
  error: unknown,
  kind: 'incoming' | 'outgoing',
  account?: {
    isYahoo: boolean
    isOAuth: boolean
    bridgeUserId?: string | null
    imapHost?: string | null
  }
): string {
  const e = (error instanceof Error ? error : new Error(String(error))) as MailError
  if (account?.bridgeUserId) return bridgeProblem(e)
  const code = e.code ?? ''
  const about = `${code} ${e.message}`

  if (error instanceof BlockedAddressError) {
    return `the ${kind} server isn't on the public internet, so this Chatter server won't connect to it.`
  }
  // Signed out by the provider: it already says what to do (MailOAuthService).
  if (e.name === 'MailAuthExpired') return e.message
  if (e.authenticationFailed || code === 'EAUTH') {
    if (account?.isYahoo && !account.isOAuth) {
      return "Yahoo didn't accept the app password. Make a new app password at Yahoo, then sign in again in Settings → Email → Accounts."
    }
    if (!account?.isOAuth && isGmailServer(account?.imapHost)) {
      return "Google didn't accept the app password. Google deletes them when you change your Google password: make a new one at Google, then sign in again in Settings → Email → Accounts."
    }
    return `the ${kind} server didn't accept the user name or password. Some providers need an app password.`
  }
  const said = serverSaid(e)
  if (said) return `the ${kind} server said: ${said}`
  if (/ENOTFOUND|EAI_AGAIN/.test(about)) {
    return `there's no ${kind} server at that address. Check its name in Settings → Email → Accounts.`
  }
  if (/ECONNREFUSED|EHOSTUNREACH|ENETUNREACH/.test(about)) {
    return `the ${kind} server isn't answering. Check its address and port in Settings → Email → Accounts.`
  }
  if (CERTIFICATE.test(about)) {
    return `a secure connection to the ${kind} server didn't work. Check its port and "Use TLS" in Settings → Email → Accounts.`
  }
  if (/TIMEDOUT|TIMEOUT|timed? ?out|Greeting never received/i.test(about)) {
    return `the ${kind} server took too long to answer. Try again in a moment.`
  }
  if (/ECONNRESET|EPIPE|ECONNECTION|closed|NoConnection/i.test(about)) {
    return `the connection to the ${kind} server was lost. Try again in a moment.`
  }
  return `the ${kind} server had a problem. Try again in a moment.`
}

/** Why a model's download stopped. */
export function downloadProblem(error: unknown): string {
  const e = error as Error & { code?: string; cause?: { code?: string } }
  const code = e?.code ?? e?.cause?.code ?? ''
  if (code === 'ENOSPC') return "There isn't enough free space for this model."
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return "Chatter isn't allowed to save the model where models are kept."
  }
  return 'The download stopped. Check the connection and try again: it carries on where it stopped.'
}
