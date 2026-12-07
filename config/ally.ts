import env from '#start/env'
import { defineConfig, services } from '@adonisjs/ally'
import { microsoftService } from '#services/ally/microsoft_driver'

/**
 * All providers are always declared so their types stay stable. Drivers
 * are created lazily, and only providers listed in
 * `chatter.auth.providers` (credentials set) are ever offered or used.
 */
// Must match the redirect URI registered with each provider.
const callbackUrl = (provider: string) => `${env.get('APP_URL')}/auth/${provider}/callback`

const allyConfig = defineConfig({
  google: services.google({
    clientId: env.get('GOOGLE_CLIENT_ID', ''),
    clientSecret: env.get('GOOGLE_CLIENT_SECRET')?.release() ?? '',
    callbackUrl: callbackUrl('google'),
  }),
  // Not built into Ally; see app/services/ally/microsoft_driver.ts.
  microsoft: microsoftService({
    clientId: env.get('MICROSOFT_CLIENT_ID', ''),
    clientSecret: env.get('MICROSOFT_CLIENT_SECRET')?.release() ?? '',
    callbackUrl: callbackUrl('microsoft'),
    tenant: env.get('MICROSOFT_TENANT', 'common'),
  }),
  facebook: services.facebook({
    clientId: env.get('FACEBOOK_CLIENT_ID', ''),
    clientSecret: env.get('FACEBOOK_CLIENT_SECRET')?.release() ?? '',
    callbackUrl: callbackUrl('facebook'),
    // Facebook only returns the email when it's requested explicitly.
    scopes: ['email', 'public_profile'],
    userFields: ['id', 'name', 'email'],
  }),
})

export default allyConfig

declare module '@adonisjs/ally/types' {
  interface SocialProviders extends InferSocialProviders<typeof allyConfig> {}
}
