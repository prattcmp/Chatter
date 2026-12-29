import env from '#start/env'

type EnvGet = (key: string) => unknown

/**
 * The website's client ids for Private mailboxes (frontend/mail/lib/website_mail.ts):
 * only a client id each, no secret. Without ids of their own, the same apps
 * as Always on mailboxes: a Google web client and a Microsoft app
 * registration can take the return address APP_URL/mail-signed-in.html too
 * (README). config/email.ts offers these, and websiteOrigins lets the page
 * reach them: both come from here, so the page is never offered a provider
 * its content security policy won't let it reach.
 */
export function websiteClientIds(get: EnvGet) {
  const first = (...keys: string[]) =>
    keys.map((key) => get(key)).find((value): value is string => !!value) ?? null
  return {
    // GOOGLE_MAIL_OAUTH: see config/email.ts.
    google:
      get('GOOGLE_MAIL_OAUTH') === false
        ? null
        : first('GOOGLE_WEBSITE_MAIL_CLIENT_ID', 'GOOGLE_MAIL_CLIENT_ID', 'GOOGLE_CLIENT_ID'),
    microsoft: first(
      'MICROSOFT_WEBSITE_MAIL_CLIENT_ID',
      'MICROSOFT_MAIL_CLIENT_ID',
      'MICROSOFT_CLIENT_ID'
    ),
  }
}

/** Where the page may talk to besides this server, for those providers. */
export function websiteOrigins(ids: ReturnType<typeof websiteClientIds>) {
  return [
    ...(ids.google ? ['https://gmail.googleapis.com'] : []),
    ...(ids.microsoft ? ['https://graph.microsoft.com', 'https://login.microsoftonline.com'] : []),
  ]
}

export const WEBSITE_CLIENT_IDS = websiteClientIds((key) => env.get(key as never))

/** For the content security policies. Free of app services, so config files can ask. */
export const WEBSITE_MAIL = websiteOrigins(WEBSITE_CLIENT_IDS)
