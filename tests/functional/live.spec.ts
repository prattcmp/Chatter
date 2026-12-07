import { test } from '@japa/runner'
import emitter from '@adonisjs/core/services/emitter'
import { Mailer } from '@adonisjs/mail'
import { SMTPTransport } from '@adonisjs/mail/transports/smtp'
import MagicLinkNotification from '#mails/magic_link_notification'

/**
 * Live tests against real services. Each one is skipped unless its LIVE_*
 * keys are set in .env.test (see README.md → Testing). They never run in
 * a normal `node ace test`.
 */
const env = (key: string) => process.env[key]?.trim() || undefined
const has = (...keys: string[]) => keys.every((key) => env(key))

// Where providers send the user back; must be registered with each provider.
const appUrl = env('LIVE_APP_URL') ?? env('APP_URL') ?? 'http://localhost:3334'
const callbackUrl = (provider: string) => `${appUrl}/auth/${provider}/callback`

/**
 * Asks the provider's authorize endpoint whether it accepts this client and
 * callback URL. A real sign-in needs a person, so this stops at the provider's
 * login page: reaching it (instead of an error) proves the credentials and
 * redirect URI are set up correctly.
 */
async function assertProviderAccepts(authorizeUrl: string, errorMarkers: RegExp) {
  const response = await fetch(authorizeUrl, { redirect: 'manual' })
  const body = response.status < 300 ? await response.text() : ''
  const location = response.headers.get('location') ?? ''

  if (response.status >= 400 || errorMarkers.test(body) || errorMarkers.test(location)) {
    throw new Error(
      `Provider rejected the client or callback URL (${response.status}): ${location || body.slice(0, 300)}`
    )
  }
}

test.group('Live services (opt-in)', () => {
  test('SMTP: a magic-link email is accepted by the real mail server', async ({ assert }) => {
    const mailer = new Mailer(
      'live-smtp',
      new SMTPTransport({
        host: env('LIVE_SMTP_HOST')!,
        port: Number(env('LIVE_SMTP_PORT') ?? 587),
        auth: env('LIVE_SMTP_USERNAME')
          ? { type: 'login', user: env('LIVE_SMTP_USERNAME')!, pass: env('LIVE_SMTP_PASSWORD')! }
          : undefined,
      }),
      emitter,
      { from: { address: env('LIVE_MAIL_FROM') ?? env('LIVE_SMTP_USERNAME')!, name: 'Chatter' } }
    )

    const to = env('LIVE_MAIL_TO')!
    const response = await mailer.send(
      new MagicLinkNotification(to, `${appUrl}/auth/magic/live-test`, 'login', '15m')
    )

    assert.include(response.original.accepted.map(String), to)
  }).skip(!has('LIVE_SMTP_HOST', 'LIVE_MAIL_TO'), 'Set LIVE_SMTP_* and LIVE_MAIL_TO to run')

  test('Google accepts the client ID and callback URL', async () => {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: env('LIVE_GOOGLE_CLIENT_ID')!,
      redirect_uri: callbackUrl('google'),
      response_type: 'code',
      scope: 'openid email profile',
      state: 'live-test',
    }).toString()
    await assertProviderAccepts(url.toString(), /invalid_client|redirect_uri_mismatch|error=/i)
  }).skip(!has('LIVE_GOOGLE_CLIENT_ID'), 'Set LIVE_GOOGLE_CLIENT_ID to run')

  test('Microsoft accepts the client ID and callback URL', async () => {
    const tenant = env('LIVE_MICROSOFT_TENANT') ?? 'common'
    const url = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`)
    url.search = new URLSearchParams({
      client_id: env('LIVE_MICROSOFT_CLIENT_ID')!,
      redirect_uri: callbackUrl('microsoft'),
      response_type: 'code',
      response_mode: 'query',
      scope: 'openid profile email User.Read',
      state: 'live-test',
    }).toString()
    await assertProviderAccepts(url.toString(), /AADSTS\d+|error=/i)
  }).skip(!has('LIVE_MICROSOFT_CLIENT_ID'), 'Set LIVE_MICROSOFT_CLIENT_ID to run')

  test('Facebook accepts the app ID and callback URL', async () => {
    const url = new URL('https://www.facebook.com/v10.0/dialog/oauth')
    url.search = new URLSearchParams({
      client_id: env('LIVE_FACEBOOK_CLIENT_ID')!,
      redirect_uri: callbackUrl('facebook'),
      response_type: 'code',
      scope: 'email,public_profile',
      state: 'live-test',
    }).toString()
    await assertProviderAccepts(url.toString(), /Invalid App ID|URL Blocked|error_code=/i)
  }).skip(!has('LIVE_FACEBOOK_CLIENT_ID'), 'Set LIVE_FACEBOOK_CLIENT_ID to run')
})
