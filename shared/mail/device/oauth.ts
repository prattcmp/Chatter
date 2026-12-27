/**
 * Signing a device in to Gmail or Microsoft 365 itself: the provider's own
 * page, opened by the app, then tokens that only this device has. The apps
 * are public clients (RFC 8252), so PKCE proves that the answer came back to
 * the app that asked.
 */
import { randomBytes, fromB64, fromUtf8, toB64, utf8 } from '../../e2ee/bytes.js'
import { sha256Hash } from '../../e2ee/primitives.js'
import { OAUTH_PROVIDERS, type DeviceOAuthProvider } from '../oauth_providers.js'
import { type Host, type Login, MailServerError } from './host.js'

/** An app registered with a provider. */
export type OAuthApp = {
  clientId: string
  /** Google gives desktop apps one, and says it isn't a secret. Never needed on the iPhone. */
  clientSecret?: string
}
export type OAuthApps = Partial<Record<DeviceOAuthProvider, OAuthApp>>

/** What a device keeps to sign in with. */
export type OAuthLogin = {
  user: string
  provider: DeviceOAuthProvider
  refreshToken: string
  /** The person also let it change their vacation reply. */
  vacation?: boolean
}

/** A sign-in under way: kept by the app until the page comes back. */
export type SignInStart = { url: string; state: string; verifier: string }

/** The provider signed this device out (or its access was taken back). */
export class SignedOutError extends MailServerError {
  constructor(provider: DeviceOAuthProvider) {
    super('signed-out', OAUTH_PROVIDERS[provider].label)
  }
}

const form = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&')

const at = (url: string) => url.replace('{tenant}', 'common')

export function startSignIn(
  provider: DeviceOAuthProvider,
  app: OAuthApp,
  redirect: string,
  address?: string,
  vacation = false
): SignInStart {
  const info = OAUTH_PROVIDERS[provider]
  const state = toB64(randomBytes(24))
  const verifier = toB64(randomBytes(32))
  const query = form({
    client_id: app.clientId,
    redirect_uri: redirect,
    response_type: 'code',
    scope: [...info.scopes, ...(vacation ? [info.vacationScope] : [])].join(' '),
    state,
    code_challenge: toB64(sha256Hash(utf8(verifier))),
    code_challenge_method: 'S256',
    ...info.extraParams,
    ...(address && { login_hint: address }),
  })
  return { url: `${at(info.authorizeUrl)}?${query}`, state, verifier }
}

/** The page came back to `callback`. Null: the person said no there. */
export async function finishSignIn(
  host: Host,
  provider: DeviceOAuthProvider,
  app: OAuthApp,
  redirect: string,
  start: Pick<SignInStart, 'state' | 'verifier'>,
  callback: string,
  vacation = false
): Promise<OAuthLogin | null> {
  const answer = new Map(
    (callback.split('?')[1] ?? '')
      .split('#')[0]
      .split('&')
      .map((pair) => {
        const [name, value = ''] = pair.split('=')
        return [name, decodeURIComponent(value.replace(/\+/g, ' '))]
      })
  )
  if (answer.get('state') !== start.state) throw new Error('That sign-in wasn’t started here.')
  if (answer.get('error') === 'access_denied') return null
  const code = answer.get('code')
  if (!code) throw new Error(answer.get('error_description') || 'The provider didn’t sign you in.')
  const tokens = await askForTokens(host, provider, app, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect,
    code_verifier: start.verifier,
    ...forMail(provider),
  })
  // It came straight from the provider over TLS: its signature needs no checking.
  const claims = tokens.id_token
    ? (JSON.parse(fromUtf8(fromB64(tokens.id_token.split('.')[1] ?? ''))) as {
        email?: string
        preferred_username?: string
      })
    : {}
  const user = (claims.email ?? claims.preferred_username ?? '').trim().toLowerCase()
  if (!user.includes('@')) throw new Error('The provider didn’t say which address this is.')
  if (!tokens.refresh_token) {
    throw new Error('The provider didn’t allow offline access. Try connecting again.')
  }
  remember(tokens.refresh_token, tokens)
  // Google lets people leave out part of what's asked.
  const allowed =
    vacation &&
    (provider !== 'google' ||
      Boolean(tokens.scope?.split(' ').includes(OAUTH_PROVIDERS.google.vacationScope)))
  const login = { user, provider, refreshToken: tokens.refresh_token }
  return allowed ? { ...login, vacation: true } : login
}

type Tokens = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  id_token?: string
  scope?: string
  error?: string
  error_description?: string
}

/** Microsoft's tokens are each for one service: for its mail servers, unless `scope` says otherwise. */
const forMail = (provider: DeviceOAuthProvider): Record<string, string> =>
  provider === 'microsoft' ? { scope: OAUTH_PROVIDERS.microsoft.scopes.join(' ') } : {}

/** Access tokens still good, by the refresh token they came from. Never stored. */
const access = new Map<string, { token: string; until: number }>()

function remember(refreshToken: string, tokens: Tokens) {
  // A minute early, so one doesn't end in the middle of a sync.
  const until = Date.now() + ((tokens.expires_in ?? 3000) - 60) * 1000
  access.set(refreshToken, { token: tokens.access_token!, until })
}

/** How to sign in to the mail server now, and the refresh token to keep if it changed. */
export async function freshLogin(
  host: Host,
  apps: OAuthApps,
  login: OAuthLogin
): Promise<{ login: Login; refreshToken: string | null }> {
  const { user, provider, refreshToken } = login
  const known = access.get(refreshToken)
  if (known && known.until > Date.now()) {
    return { login: { user, accessToken: known.token }, refreshToken: null }
  }
  const app = apps[provider]
  if (!app) throw new Error(`This app can’t sign in to ${OAUTH_PROVIDERS[provider].label}.`)
  const tokens = await askForTokens(host, provider, app, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    ...forMail(provider),
  })
  access.delete(refreshToken)
  const next = tokens.refresh_token ?? refreshToken
  remember(next, tokens)
  return {
    login: { user, accessToken: tokens.access_token! },
    refreshToken: next === refreshToken ? null : next,
  }
}

/** A token for the provider's vacation settings, and the refresh token to keep if it changed. */
export async function vacationToken(
  host: Host,
  apps: OAuthApps,
  login: OAuthLogin
): Promise<{ token: string; refreshToken: string | null }> {
  const { provider } = login
  if (provider === 'google') {
    const { login: now, refreshToken } = await freshLogin(host, apps, login)
    return { token: 'accessToken' in now ? now.accessToken : '', refreshToken }
  }
  const app = apps[provider]
  if (!app) throw new Error(`This app can’t sign in to ${OAUTH_PROVIDERS[provider].label}.`)
  const tokens = await askForTokens(host, provider, app, {
    grant_type: 'refresh_token',
    refresh_token: login.refreshToken,
    scope: `offline_access ${OAUTH_PROVIDERS[provider].vacationScope}`,
  })
  const next = tokens.refresh_token ?? login.refreshToken
  if (next === login.refreshToken) return { token: tokens.access_token!, refreshToken: null }
  // The mail servers' token goes on being good, under its new name.
  const known = access.get(login.refreshToken)
  access.delete(login.refreshToken)
  if (known) access.set(next, known)
  return { token: tokens.access_token!, refreshToken: next }
}

async function askForTokens(
  host: Host,
  provider: DeviceOAuthProvider,
  app: OAuthApp,
  fields: Record<string, string>
) {
  const { status, body } = await host.postForm(
    at(OAUTH_PROVIDERS[provider].tokenUrl),
    form({
      client_id: app.clientId,
      ...(app.clientSecret && { client_secret: app.clientSecret }),
      ...fields,
    })
  )
  let tokens: Tokens = {}
  try {
    tokens = JSON.parse(body) as Tokens
  } catch {
    // Not from the provider: its status says enough.
  }
  if (tokens.error === 'invalid_grant') throw new SignedOutError(provider)
  if (status >= 300 || !tokens.access_token) {
    throw new MailServerError(
      'said',
      tokens.error_description || tokens.error || `sign-in answered ${status}`
    )
  }
  return tokens
}
