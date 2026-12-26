import { MockAgent, getGlobalDispatcher, setGlobalDispatcher, type Dispatcher } from 'undici'
import type { ApiClient } from '@japa/api-client'

/**
 * Stand-in for Google, Microsoft and Facebook. The real Ally drivers run
 * unchanged and make their real token and profile requests (through Node's
 * global fetch); undici's MockAgent answers them instead of the internet.
 */
export function mockOAuthProviders() {
  const previous: Dispatcher = getGlobalDispatcher()
  const agent = new MockAgent()
  agent.disableNetConnect()
  setGlobalDispatcher(agent)

  const token = { access_token: 'mock-access-token', token_type: 'bearer', expires_in: 3600 }

  return {
    /** Google: verified email, profile from the OpenID userinfo endpoint. */
    google(profile: { sub: string; name: string; email: string; email_verified: boolean }) {
      agent
        .get('https://oauth2.googleapis.com')
        .intercept({ path: '/token', method: 'POST' })
        .reply(200, { ...token, id_token: 'mock-id-token', scope: 'openid email profile' })
      agent
        .get('https://www.googleapis.com')
        .intercept({ path: (p) => p.startsWith('/oauth2/v3/userinfo'), method: 'GET' })
        .reply(200, profile)
    },

    /**
     * Microsoft identity platform + Graph /me (our custom driver). `idToken`
     * holds the ID token's claims (tid, email, xms_edov); it's unsigned, like
     * the driver accepts from the token endpoint.
     */
    microsoft(
      profile: { id: string; displayName: string; mail: string },
      { tenant = 'common', idToken }: { tenant?: string; idToken?: Record<string, unknown> } = {}
    ) {
      const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url')
      agent
        .get('https://login.microsoftonline.com')
        .intercept({ path: `/${tenant}/oauth2/v2.0/token`, method: 'POST' })
        .reply(
          200,
          idToken
            ? { ...token, id_token: `${encode({ alg: 'RS256' })}.${encode(idToken)}.sig` }
            : token
        )
      agent
        .get('https://graph.microsoft.com')
        .intercept({ path: (p) => p.startsWith('/v1.0/me'), method: 'GET' })
        .reply(200, profile)
    },

    /** Facebook Graph API. */
    facebook(profile: { id: string; name: string; email: string }) {
      agent
        .get('https://graph.facebook.com')
        .intercept({ path: (p) => p.startsWith('/v10.0/oauth/access_token'), method: 'POST' })
        .reply(200, token)
      agent
        .get('https://graph.facebook.com')
        .intercept({ path: (p) => p.startsWith('/v10.0/me'), method: 'GET' })
        .reply(200, profile)
    },

    /** Fails if a mocked endpoint was never called. */
    assertAllCalled: () => agent.assertNoPendingInterceptors(),

    restore: async () => {
      setGlobalDispatcher(previous)
      await agent.close()
    },
  }
}

/**
 * Runs the browser side of OAuth: starts at /auth/<provider>/redirect, reads
 * the `state` the app sent to the provider, and comes back to the callback
 * with a code and the cookies the redirect set (as a browser would).
 */
export async function completeOAuth(
  client: ApiClient,
  provider: string,
  options: { appChallenge?: string; handback?: number } = {}
) {
  // The iOS app starts on /auth/:provider/app, which records its challenge
  // (and the desktop app's handback port) in the session; the session then
  // carries through to the callback.
  let start = client.get(`/auth/${provider}/redirect`)
  if (options.appChallenge) {
    const app = await client
      .get(`/auth/${provider}/app`)
      .qs({
        challenge: options.appChallenge,
        ...(options.handback && { handback: options.handback }),
      })
      .redirects(0)
    start = start.withSession(app.session())
  }
  const redirect = await start.redirects(0)
  const authorizeUrl = new URL(redirect.header('location') ?? '')
  const state = authorizeUrl.searchParams.get('state') ?? ''

  let callback = client
    .get(`/auth/${provider}/callback`)
    .qs({ code: 'mock-authorization-code', state })
    .redirects(0)
  for (const cookie of Object.values(redirect.cookies())) {
    if (cookie.name === 'adonis-session') continue
    callback = callback.withEncryptedCookie(cookie.name, cookie.value)
  }
  if (options.appChallenge) callback = callback.withSession(redirect.session())

  return { authorizeUrl, response: await callback }
}
