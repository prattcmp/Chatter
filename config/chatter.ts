import env from '#start/env'

/**
 * Social providers Chatter supports. Each is offered only when both
 * its client id and secret are set in the environment.
 */
export const SOCIAL_PROVIDERS = ['google', 'microsoft', 'facebook'] as const
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number]

// [client id, client secret] per provider, used to decide which are enabled.
const credentials: Record<SocialProvider, [string | undefined, unknown]> = {
  google: [env.get('GOOGLE_CLIENT_ID'), env.get('GOOGLE_CLIENT_SECRET')],
  microsoft: [env.get('MICROSOFT_CLIENT_ID'), env.get('MICROSOFT_CLIENT_SECRET')],
  facebook: [env.get('FACEBOOK_CLIENT_ID'), env.get('FACEBOOK_CLIENT_SECRET')],
}

export function smsDriver(input: {
  enabled: boolean | undefined
  hasKey: boolean
  nodeEnv: string
}): 'bird' | 'log' | 'none' {
  if (input.enabled === false) return 'none'
  if (input.hasKey && input.nodeEnv !== 'test') return 'bird'
  return input.nodeEnv === 'production' ? 'none' : 'log'
}

const chatterConfig = {
  sms: {
    /**
     * How codes are texted: not at all with SMS_ENABLED=false; Bird when its
     * key is set (except in tests, which never text anyone); otherwise logged
     * (development and tests) or not sent at all (production). With 'none',
     * every way of using a phone number for codes is hidden.
     */
    driver: smsDriver({
      enabled: env.get('SMS_ENABLED'),
      hasKey: Boolean(env.get('BIRD_API_KEY')),
      nodeEnv: env.get('NODE_ENV'),
    }),
    birdApiKey: env.get('BIRD_API_KEY'),

    /**
     * Our own number at Bird, for texts that aren't codes: telling a number
     * that someone tried to add it to another account. Without one those
     * aren't sent; codes don't need it.
     */
    from: env.get('BIRD_SMS_FROM'),

    /**
     * What a text (each segment of a long one) is assumed to cost, in tenths of a US cent, rounded up.
     * US: $0.0035 plus up to $0.005 for the carrier. Canada: carriers charge
     * up to $0.0154, and Bird's own price isn't published, so this is a
     * cautious guess.
     */
    costs: { US: 10, CA: 50 } as Record<string, number>,

    /**
     * How far each kind of text may take the month's spending: $5 in all.
     * Only two-factor codes can use the last quarter, so however many new
     * numbers or phone sign-ins there are (or someone running them up on
     * purpose, signed out), people with two-factor on can still sign in.
     * Notices stop at half, so they never keep anyone from getting a code.
     */
    ceilings: { notice: 2500, code: 3750, login: 3750, signin: 5000 },
  },

  auth: {
    /**
     * When disabled (the default), the app runs as a single default user.
     * Visitors are asked only for their name on first run. Always off in
     * local mail mode, where the desktop app's token stands in for sign-in.
     */
    enabled: env.get('AUTH_ENABLED', false) && !env.get('CHATTER_LOCAL_MAIL', false),

    /**
     * Email of the single user every request is logged in as when
     * auth is disabled.
     */
    defaultUserEmail: 'default@chatter.local',

    /**
     * How long a magic link stays valid.
     */
    magicLinkTtl: '15m',

    /**
     * At most one magic link per email address in this window, whichever
     * IP or page asks for it. Requests inside the window send nothing; the
     * link already sent stays valid.
     */
    magicLinkCooldown: '60s',

    /**
     * Log magic links instead of emailing them. On by default in
     * development when no SMTP server is configured.
     */
    logMagicLinks: !env.get('SMTP_HOST') && env.get('NODE_ENV') !== 'production',

    /**
     * Social providers with credentials configured.
     */
    providers: SOCIAL_PROVIDERS.filter((name) => {
      const [id, secret] = credentials[name]
      return Boolean(id && secret)
    }) as SocialProvider[],
  },

  /**
   * Limits on what anonymous uploads (vaults, images, videos) may store.
   * See StorageGuard.
   */
  storage: {
    /**
     * What one network may add in a day, in bytes as uploaded (base64).
     * Far above what one household or office sends in pictures and videos.
     */
    dailyBytesPerNetwork: env.get('STORAGE_DAILY_BYTES_PER_NETWORK', 2_000_000_000),

    /** New uploads are refused while the database's disk has less free than this. */
    minFreeBytes: env.get('STORAGE_MIN_FREE_BYTES', 5_000_000_000),

    /**
     * Mail one person's accounts may bring in through this server, together.
     * The desktop app's local engine has no cap. See MailQuota.
     */
    mailSyncMaxBytes: env.get('MAIL_SYNC_MAX_BYTES', 5_000_000_000),
  },

  /**
   * Invite emails to addresses without an account (InviteMailService). On
   * top of each address's own limits: how many one network may trigger a day.
   */
  invites: {
    emailsPerNetworkPerDay: 20,
  },

  /**
   * The iOS app (mobile/), a native shell around this site.
   */
  ios: {
    /** Apple team id and bundle id: "<team>.<bundle>" in apple-app-site-association. */
    teamId: env.get('APPLE_TEAM_ID'),
    bundleId: env.get('IOS_BUNDLE_ID'),

    /**
     * APNs token auth (a .p8 key from the Apple developer account). The PEM
     * may be given with literal "\n"s, as it's a single env line.
     */
    apns: {
      keyId: env.get('APNS_KEY_ID'),
      privateKey: env.get('APNS_PRIVATE_KEY')?.release().replaceAll('\\n', '\n'),
      // Development builds get sandbox tokens; TestFlight and App Store builds production ones.
      sandbox: env.get('APNS_SANDBOX', env.get('NODE_ENV') !== 'production'),
    },

    /**
     * Also give "stay signed in" tokens to requests that only carry the app's
     * user agent, as app builds that load the website itself do. Off by
     * default: any browser can send that user agent (see mayRememberDevice).
     */
    legacyRememberMe: env.get('IOS_LEGACY_REMEMBER_ME', false),
  },

  /**
   * Your own Terms and Privacy Policy, as HTML files relative to the app
   * root. None ship with Chatter: the default folder is gitignored, and
   * each operator writes their own. /terms and /privacy serve the files
   * as-is (404 while missing), and links to them appear once they exist.
   * `pnpm deploy:vm` copies the folder into the build (see adonisrc.ts).
   */
  legal: {
    terms: 'frontend/pages/legal/terms_and_conditions.html',
    privacy: 'frontend/pages/legal/privacy_policy.html',
  },
}

export default chatterConfig
export type ChatterConfig = typeof chatterConfig
