import env from '#start/env'

/**
 * Where the website's page may talk to besides this server: Gmail's and
 * Microsoft's own services, if the website offers Private mailboxes there
 * (frontend/mail/lib/website_mail.ts, config/email.ts). For its content
 * security policies. Free of app services, so config files can ask.
 */
export const WEBSITE_MAIL = [
  ...(env.get('GOOGLE_WEBSITE_MAIL_CLIENT_ID') ? ['https://gmail.googleapis.com'] : []),
  ...(env.get('MICROSOFT_WEBSITE_MAIL_CLIENT_ID')
    ? ['https://graph.microsoft.com', 'https://login.microsoftonline.com']
    : []),
]
