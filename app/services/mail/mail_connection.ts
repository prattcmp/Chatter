import config from '@adonisjs/core/services/config'
import type MailAccount from '#models/mail/mail_account'
import type { OAuthProvider } from '#models/mail/mail_account'
import MailOAuthService, { OAUTH_PROVIDERS } from '#services/mail/mail_oauth_service'
import ProtonBridgeService from '#services/mail/proton_bridge_service'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'
import { resolvePublicHost } from '#services/public_net'

/** Where to connect for a mail server, once it's known to be allowed (config/email.ts). */
export function mailServer(host: string) {
  return resolvePublicHost(host, config.get<boolean>('email.privateServers', false))
}

/** A login: a password, or an OAuth access token (XOAUTH2). */
export type MailAuth = { user: string; pass: string } | { user: string; accessToken: string }

/** Where to connect for IMAP or SMTP, and how to log in. */
export type MailTarget = {
  /** What to connect to (an address once resolved). */
  host: string
  /** The name to check the certificate against, when `host` is an address. */
  servername?: string
  port: number
  secure: boolean
  auth: MailAuth | null
  /** Always encrypted, and only with a certificate signed by this one (Proton Mail Bridge's own). */
  certificate?: string
  /** The name to show in errors. */
  label: string
}

/**
 * How one mail account connects, by provider:
 *
 * - imap: its own servers, only on public addresses (config/email.ts), with its password;
 * - google, microsoft: their servers, with an OAuth access token;
 * - yahoo: its servers, with an OAuth access token or an app password;
 * - proton: Proton Mail Bridge on this server, on loopback, with the bridge password.
 *
 * The provider's servers are fixed here, never taken from the account's
 * row, so an OAuth token, app password or bridge password only ever goes where it belongs.
 */
export async function imapTarget(account: MailAccount): Promise<MailTarget> {
  if (account.bridgeUserId) return bridgeTarget(account, 'imapPort')
  if (account.provider === 'proton') {
    const { host, port } = ProtonBridgeService.localImap()
    return { host, port, secure: false, auth: bridgeAuth(account), label: 'Proton bridge' }
  }
  if (account.isOAuth || account.provider === 'yahoo') {
    const server = OAUTH_PROVIDERS[account.provider as OAuthProvider].imap
    return { ...server, auth: await providerAuth(account), label: server.host }
  }
  const { address, servername } = await mailServer(account.imapHost!)
  return {
    host: address,
    servername,
    port: account.imapPort ?? (account.imapSecure ? 993 : 143),
    secure: account.imapSecure,
    auth: { user: account.imapUsername!, pass: account.imapPassword! },
    label: account.imapHost!,
  }
}

export async function smtpTarget(account: MailAccount): Promise<MailTarget> {
  if (account.bridgeUserId) return bridgeTarget(account, 'smtpPort')
  if (account.provider === 'proton') {
    const { host, port } = ProtonBridgeService.localSmtp()
    return { host, port, secure: false, auth: bridgeAuth(account), label: 'Proton bridge' }
  }
  if (account.isOAuth || account.provider === 'yahoo') {
    const server = OAUTH_PROVIDERS[account.provider as OAuthProvider].smtp
    return { ...server, auth: await providerAuth(account), label: server.host }
  }
  const { address, servername } = await mailServer(account.smtpHost!)
  return {
    host: address,
    servername,
    port: account.smtpPort ?? (account.smtpSecure ? 465 : 587),
    secure: account.smtpSecure,
    auth:
      account.smtpUsername && account.smtpPassword
        ? { user: account.smtpUsername, pass: account.smtpPassword }
        : null,
    label: account.smtpHost!,
  }
}

/** An access token, or for a Yahoo account that has one, its app password. */
async function providerAuth(account: MailAccount): Promise<MailAuth> {
  const user = account.emailAddress!
  if (!account.isOAuth) return { user, pass: account.imapPassword! }
  return { user, accessToken: await MailOAuthService.accessToken(account) }
}

/**
 * Proton Mail Bridge: only ever on this machine, at the port it has now. It
 * makes its own certificate, so that very one is what's checked for.
 */
async function bridgeTarget(
  account: MailAccount,
  port: 'imapPort' | 'smtpPort'
): Promise<MailTarget> {
  const address = await ProtonMail.address()
  return {
    host: '127.0.0.1',
    port: address[port],
    secure: false,
    certificate: address.certificate,
    auth: bridgeAuth(account),
    label: 'Proton Mail Bridge',
  }
}

function bridgeAuth(account: MailAccount): MailAuth {
  return { user: account.emailAddress!, pass: account.imapPassword! }
}
