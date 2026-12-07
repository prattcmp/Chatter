import type { HttpContext } from '@adonisjs/core/http'
import { Oauth2Driver } from '@adonisjs/ally'
import type {
  AllyDriverContract,
  AllyUserContract,
  ApiRequestContract,
  Oauth2AccessToken,
  Oauth2DriverConfig,
  RedirectRequestContract,
} from '@adonisjs/ally/types'

export type MicrosoftScopes = 'openid' | 'profile' | 'email' | 'offline_access' | 'User.Read'

export type MicrosoftDriverConfig = Oauth2DriverConfig & {
  /**
   * Azure AD tenant: "common" (any account), "organizations",
   * "consumers" or a specific tenant id. Defaults to "common".
   */
  tenant?: string
  scopes?: MicrosoftScopes[]
}

/**
 * Tenant id Microsoft uses for every personal (consumer) account.
 */
const CONSUMERS_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'

/**
 * The ID token claims this driver reads.
 */
type IdTokenClaims = { tid?: string; email?: string; xms_edov?: boolean | string }

/**
 * Microsoft identity platform (v2.0) driver for Ally.
 *
 * Graph's `mail` / `userPrincipalName` can be set to anything by a tenant
 * admin ("nOAuth"), so it's never trusted. The email counts as verified only
 * when the ID token vouches for it:
 *
 * - personal accounts (consumers tenant): `email` is the Microsoft account's
 *   sign-in address, which Microsoft verified when the account was made;
 * - work/school accounts with `xms_edov: true`: the tenant proved it owns
 *   the email's domain. `email` and `xms_edov` are optional claims that must
 *   be enabled on the app registration (Token configuration → ID token).
 *
 * Anything else is `unsupported`, so the email's owner confirms it by link.
 */
export class MicrosoftDriver
  extends Oauth2Driver<Oauth2AccessToken, MicrosoftScopes>
  implements AllyDriverContract<Oauth2AccessToken, MicrosoftScopes>
{
  protected authorizeUrl: string
  protected accessTokenUrl: string
  protected userInfoUrl = 'https://graph.microsoft.com/v1.0/me'

  protected codeParamName = 'code'
  protected errorParamName = 'error'
  protected stateCookieName = 'microsoft_oauth_state'
  protected stateParamName = 'state'
  protected scopeParamName = 'scope'
  protected scopesSeparator = ' '

  constructor(
    ctx: HttpContext,
    public config: MicrosoftDriverConfig
  ) {
    super(ctx, config)

    const tenant = config.tenant || 'common'
    this.authorizeUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`
    this.accessTokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`

    this.loadState()
  }

  // Ask for a basic profile and email; response_mode=query returns the code in the URL.
  protected configureRedirectRequest(request: RedirectRequestContract<MicrosoftScopes>) {
    request.scopes(this.config.scopes || ['openid', 'profile', 'email', 'User.Read'])
    request.param('response_type', 'code')
    request.param('response_mode', 'query')
  }

  // Microsoft's v2.0 token endpoint expects the scopes again.
  protected configureAccessTokenRequest(request: ApiRequestContract) {
    request.field(
      'scope',
      (this.config.scopes || ['openid', 'profile', 'email', 'User.Read']).join(' ')
    )
  }

  accessDenied() {
    return this.getError() === 'access_denied'
  }

  async user(
    callback?: (request: ApiRequestContract) => void
  ): Promise<AllyUserContract<Oauth2AccessToken>> {
    const token = await this.accessToken(callback)
    const user = await this.getUserInfo(token.token, callback)

    const verifiedEmail = MicrosoftDriver.verifiedEmail(decodeIdToken(token.id_token))
    if (verifiedEmail) {
      return { ...user, email: verifiedEmail, emailVerificationState: 'verified' as const, token }
    }
    return { ...user, token }
  }

  /**
   * The ID token's email, if Microsoft vouches for it (see the class comment).
   */
  static verifiedEmail(claims: IdTokenClaims | null): string | null {
    if (!claims || typeof claims.email !== 'string' || !claims.email) return null
    const personal = claims.tid === CONSUMERS_TENANT
    const domainVerified = claims.xms_edov === true || claims.xms_edov === 'true'
    return personal || domainVerified ? claims.email : null
  }

  async userFromToken(
    token: string,
    callback?: (request: ApiRequestContract) => void
  ): Promise<AllyUserContract<{ token: string; type: 'bearer' }>> {
    return { ...(await this.getUserInfo(token, callback)), token: { token, type: 'bearer' } }
  }

  // Reads the profile from Microsoft Graph and maps it to Ally's user shape.
  // Personal accounts often lack `mail`, so fall back to userPrincipalName.
  protected async getUserInfo(token: string, callback?: (request: ApiRequestContract) => void) {
    const request = this.httpClient(this.userInfoUrl)
    request.header('Authorization', `Bearer ${token}`)
    request.header('Accept', 'application/json')
    request.parseAs('json')
    if (typeof callback === 'function') callback(request)

    const body = await request.get()
    return {
      id: String(body.id),
      nickName: body.displayName,
      name: body.displayName,
      email: (body.mail || body.userPrincipalName || null) as string | null,
      avatarUrl: null,
      emailVerificationState: 'unsupported' as 'unsupported' | 'verified',
      original: body,
    }
  }
}

/**
 * Reads an ID token's claims. The token came straight from Microsoft's token
 * endpoint over TLS, which OIDC Core 3.1.3.7 accepts in place of checking
 * the signature. Returns null if it's missing or malformed.
 */
function decodeIdToken(idToken: unknown): IdTokenClaims | null {
  if (typeof idToken !== 'string') return null
  try {
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString())
    return claims && typeof claims === 'object' ? claims : null
  } catch {
    return null
  }
}

/**
 * Ally service factory, used in config/ally.ts.
 */
export function microsoftService(config: MicrosoftDriverConfig) {
  return (ctx: HttpContext) => new MicrosoftDriver(ctx, config)
}
