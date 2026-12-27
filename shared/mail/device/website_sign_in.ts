/**
 * Signing in to Gmail or Microsoft 365 on the website: the provider's own page
 * in a window, then a token that only this page has, good for about an hour.
 * What the provider says comes back after the "#" of the return address, so
 * the Chatter server never gets it.
 *
 * Microsoft gives a code, which the page trades for a token (PKCE). Google does
 * that only for servers and apps: a page gets its token right away.
 */
import { fromB64, fromUtf8, randomBytes, toB64, utf8 } from '../../e2ee/bytes.js'
import { sha256Hash } from '../../e2ee/primitives.js'
import { OAUTH_PROVIDERS, type DeviceOAuthProvider } from '../oauth_providers.js'
import { MailServerError } from './host.js'
import { SignedOutError, type SignInStart } from './oauth.js'
import { type Fetch, GmailApi } from './provider_api.js'

/** What each provider's web service asks for. Gmail's is the same as for IMAP. */
const SCOPES: Record<DeviceOAuthProvider, string[]> = {
  google: ['https://mail.google.com/'],
  microsoft: [
    'openid',
    'email',
    'profile',
    'offline_access',
    'https://graph.microsoft.com/Mail.ReadWrite',
    'https://graph.microsoft.com/Mail.Send',
  ],
}

export type WebsiteLogin = {
  provider: DeviceOAuthProvider
  address: string
  token: string
  /** When the token ends (ms since 1970). */
  until: number
  /** Microsoft's, good for a day: the next token needs no window. */
  refreshToken: string | null
  /** The person also let it change their vacation reply. */
  vacation: boolean
}

const scopesFor = (provider: DeviceOAuthProvider, vacation: boolean) =>
  [...SCOPES[provider], ...(vacation ? [OAUTH_PROVIDERS[provider].vacationScope] : [])].join(' ')

const at = (url: string) => url.replace('{tenant}', 'common')

export function startWebsiteSignIn(
  provider: DeviceOAuthProvider,
  clientId: string,
  redirect: string,
  { address, vacation = false }: { address?: string; vacation?: boolean } = {}
): SignInStart {
  const state = toB64(randomBytes(24))
  const verifier = toB64(randomBytes(32))
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirect,
    scope: scopesFor(provider, vacation),
    state,
    ...(address ? { login_hint: address } : { prompt: 'select_account' }),
    ...(provider === 'google'
      ? { response_type: 'token' }
      : {
          response_type: 'code',
          response_mode: 'fragment',
          code_challenge: toB64(sha256Hash(utf8(verifier))),
          code_challenge_method: 'S256',
        }),
  })
  return { url: `${at(OAUTH_PROVIDERS[provider].authorizeUrl)}?${query}`, state, verifier }
}

/** Whether an answer is for this sign-in. Another tab may have one under way. */
export const answers = (start: SignInStart, answer: string) =>
  new URLSearchParams(answer).get('state') === start.state

/** `answer`: what came after the "#". Null: the person said no there. */
export async function finishWebsiteSignIn(
  fetcher: Fetch,
  provider: DeviceOAuthProvider,
  clientId: string,
  redirect: string,
  start: SignInStart,
  answer: string,
  vacation = false
): Promise<WebsiteLogin | null> {
  if (!answers(start, answer)) throw new Error('That sign-in wasn’t started here.')
  const said = new URLSearchParams(answer)
  if (said.get('error') === 'access_denied') return null
  if (said.get('error')) {
    throw new Error(said.get('error_description') || 'The provider didn’t sign you in.')
  }
  const { label } = OAUTH_PROVIDERS[provider]
  if (provider === 'google') {
    const token = said.get('access_token')
    if (!token) throw new Error('Google didn’t sign you in.')
    // People can leave out part of what's asked.
    const granted = (said.get('scope') ?? '').split(' ')
    if (!granted.includes(SCOPES.google[0])) {
      throw new Error('Google didn’t let Chatter read your mail. Sign in again and allow it.')
    }
    const address = await new GmailApi(token, fetcher).address()
    if (!address) throw new Error(`${label} didn’t say which address this is.`)
    const until = endOf(Number(said.get('expires_in')))
    const also = vacation && granted.includes(OAUTH_PROVIDERS.google.vacationScope)
    return { provider, address, token, until, refreshToken: null, vacation: also }
  }
  const tokens = await askMicrosoft(fetcher, {
    client_id: clientId,
    grant_type: 'authorization_code',
    code: said.get('code') ?? '',
    redirect_uri: redirect,
    code_verifier: start.verifier,
    scope: scopesFor(provider, vacation),
  })
  // It came straight from Microsoft over TLS: its signature needs no checking.
  const claims = JSON.parse(fromUtf8(fromB64(tokens.id_token?.split('.')[1] ?? '')) || '{}') as {
    email?: string
    preferred_username?: string
  }
  const address = (claims.email ?? claims.preferred_username ?? '').trim().toLowerCase()
  if (!address.includes('@')) throw new Error(`${label} didn’t say which address this is.`)
  return { provider, address, vacation, ...kept(tokens) }
}

/** A login that's still good, or good again. Throws SignedOutError when it needs the window. */
export async function freshWebsiteLogin(
  fetcher: Fetch,
  clientId: string,
  login: WebsiteLogin
): Promise<WebsiteLogin> {
  if (login.until > Date.now()) return login
  if (!login.refreshToken) throw new SignedOutError(login.provider)
  const tokens = await askMicrosoft(fetcher, {
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: login.refreshToken,
    scope: scopesFor(login.provider, login.vacation),
  })
  return { ...login, ...kept(tokens, login.refreshToken) }
}

type Tokens = {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  id_token?: string
  error?: string
  error_description?: string
}

/** A minute early, so it doesn't end in the middle of something. */
const endOf = (seconds: number) => Date.now() + ((seconds || 3000) - 60) * 1000

const kept = (tokens: Tokens, before: string | null = null) => ({
  token: tokens.access_token!,
  until: endOf(tokens.expires_in ?? 0),
  refreshToken: tokens.refresh_token ?? before,
})

async function askMicrosoft(fetcher: Fetch, fields: Record<string, string>) {
  const reply = await fetcher(at(OAUTH_PROVIDERS.microsoft.tokenUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  }).catch(() => {
    throw new MailServerError('closed')
  })
  const tokens = (await reply.json().catch(() => ({}))) as Tokens
  if (tokens.error === 'invalid_grant') throw new SignedOutError('microsoft')
  if (reply.status >= 300 || !tokens.access_token) {
    const why = tokens.error_description || tokens.error || `sign-in answered ${reply.status}`
    throw new MailServerError('said', why)
  }
  return tokens
}
