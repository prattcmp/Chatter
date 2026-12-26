export type OAuthProvider = 'google' | 'microsoft'

type ProviderInfo = {
  label: string
  authorizeUrl: string
  tokenUrl: string
  scopes: string[]
  /** Asked for only when someone turns on a vacation reply for a mailbox their devices fetch. */
  vacationScope: string
  extraParams: Record<string, string>
  imap: { host: string; port: number; secure: boolean }
  smtp: { host: string; port: number; secure: boolean }
}

/**
 * Gmail and Microsoft 365, by OAuth: their IMAP and SMTP servers take an
 * access token (XOAUTH2) in place of a password, so there's no app password
 * to make, and work accounts whose organization turned passwords off work.
 * The same for the server's own sign-in and for a device's (device/oauth.ts).
 */
export const OAUTH_PROVIDERS: Record<OAuthProvider, ProviderInfo> = {
  google: {
    label: 'Gmail',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: ['openid', 'email', 'profile', 'https://mail.google.com/'],
    vacationScope: 'https://www.googleapis.com/auth/gmail.settings.basic',
    // A refresh token every time, so reconnecting works.
    extraParams: { access_type: 'offline', prompt: 'consent' },
    imap: { host: 'imap.gmail.com', port: 993, secure: true },
    smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
  },
  microsoft: {
    label: 'Microsoft 365',
    authorizeUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    scopes: [
      'openid',
      'email',
      'profile',
      'offline_access',
      'https://outlook.office.com/IMAP.AccessAsUser.All',
      'https://outlook.office.com/SMTP.Send',
    ],
    // Another service than its mail servers, with tokens of its own (device/oauth.ts).
    vacationScope: 'https://graph.microsoft.com/MailboxSettings.ReadWrite',
    extraParams: { prompt: 'select_account' },
    imap: { host: 'outlook.office365.com', port: 993, secure: true },
    // STARTTLS on 587: Microsoft's only submission port.
    smtp: { host: 'smtp.office365.com', port: 587, secure: false },
  },
}
