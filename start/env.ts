/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),
  LOG_FILE: Env.schema.string.optional(),

  // App
  APP_KEY: Env.schema.secret(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),
  TRUST_PROXY: Env.schema.string.optional(),

  // Local mail mode: the desktop app's own mail engine (config/local_mail.ts)
  CHATTER_LOCAL_MAIL: Env.schema.boolean.optional(),
  LOCAL_MAIL_TOKEN: Env.schema.secret.optional(),
  LOCAL_MAIL_ORIGIN: Env.schema.string.optional(),
  LOCAL_MAIL_NAME: Env.schema.string.optional(),

  // Session
  SESSION_DRIVER: Env.schema.enum(['cookie', 'memory', 'database'] as const),

  // Database
  DB_CONNECTION: Env.schema.enum.optional(['sqlite', 'mysql'] as const),
  DB_DATABASE: Env.schema.string(),
  DB_HOST: Env.schema.string.optional(),
  DB_PORT: Env.schema.number.optional(),
  DB_USER: Env.schema.string.optional(),
  DB_PASSWORD: Env.schema.secret.optional(),

  // Auth
  AUTH_ENABLED: Env.schema.boolean.optional(),

  /*
  |----------------------------------------------------------
  | Mail (magic links). Without SMTP_HOST, links are logged
  | in development instead of sent.
  |----------------------------------------------------------
  */
  MAIL_FROM_NAME: Env.schema.string.optional(),
  MAIL_FROM_ADDRESS: Env.schema.string.optional(),
  SMTP_HOST: Env.schema.string.optional(),
  SMTP_PORT: Env.schema.number.optional(),
  SMTP_USERNAME: Env.schema.string.optional(),
  SMTP_PASSWORD: Env.schema.secret.optional(),

  /*
  |----------------------------------------------------------
  | Texted codes (signing in, adding a number, two-factor),
  | through Bird Verify. Without a key, codes are logged in
  | development and not sent at all in production.
  |----------------------------------------------------------
  */
  BIRD_API_KEY: Env.schema.secret.optional(),
  /** A number of ours at Bird (+15551234567), to text notices from. Codes don't need it. */
  BIRD_SMS_FROM: Env.schema.string.optional(),
  /** false turns texting off everywhere, even with a key. Unset: on when there's a key. */
  SMS_ENABLED: Env.schema.boolean.optional(),

  /*
  |----------------------------------------------------------
  | Rate limiting
  |----------------------------------------------------------
  */
  LIMITER_STORE: Env.schema.enum.optional(['database', 'memory'] as const),
  /** Anonymous uploads: bytes one network may add a day (default 2 GB). */
  STORAGE_DAILY_BYTES_PER_NETWORK: Env.schema.number.optional(),
  /** Anonymous uploads stop while the database's disk has less free (default 5 GB). */
  STORAGE_MIN_FREE_BYTES: Env.schema.number.optional(),
  /** Mail one person may sync through this server, in bytes (default 5 GB). */
  MAIL_SYNC_MAX_BYTES: Env.schema.number.optional(),

  /*
  |----------------------------------------------------------
  | Social login. Each provider is offered only when both
  | its client id and secret are set.
  |----------------------------------------------------------
  */
  GOOGLE_CLIENT_ID: Env.schema.string.optional(),
  GOOGLE_CLIENT_SECRET: Env.schema.secret.optional(),
  MICROSOFT_CLIENT_ID: Env.schema.string.optional(),
  MICROSOFT_CLIENT_SECRET: Env.schema.secret.optional(),
  MICROSOFT_TENANT: Env.schema.string.optional(),
  FACEBOOK_CLIENT_ID: Env.schema.string.optional(),
  FACEBOOK_CLIENT_SECRET: Env.schema.secret.optional(),

  /*
  |----------------------------------------------------------
  | The Email tab (config/email.ts): whether people's mail
  | servers may be on this machine's own network, and local
  | AI for mail rules (Qwen models run on this machine).
  |----------------------------------------------------------
  */
  EMAIL_PRIVATE_SERVERS: Env.schema.boolean.optional(),
  /** How often the server checks for new mail for iPhones, in minutes (default 5, 0: never). */
  EMAIL_CHECK_MINUTES: Env.schema.number.optional(),
  /** Tests only: let pictures and unsubscribe links reach servers on this machine. */
  EMAIL_FETCH_PRIVATE: Env.schema.boolean.optional(),
  LOCAL_AI_ENABLED: Env.schema.boolean.optional(),
  LOCAL_AI_DOWNLOADS: Env.schema.boolean.optional(),
  LOCAL_AI_MODELS_PATH: Env.schema.string.optional(),
  /** Gmail and Microsoft 365 by OAuth, with the sign-in apps' ids (or their own). */
  GOOGLE_MAIL_CLIENT_ID: Env.schema.string.optional(),
  GOOGLE_MAIL_CLIENT_SECRET: Env.schema.secret.optional(),
  MICROSOFT_MAIL_CLIENT_ID: Env.schema.string.optional(),
  MICROSOFT_MAIL_CLIENT_SECRET: Env.schema.secret.optional(),
  GOOGLE_WEBSITE_MAIL_CLIENT_ID: Env.schema.string.optional(),
  /** False: Gmail only by app password (config/email.ts), e.g. until Google verifies the app. */
  GOOGLE_MAIL_OAUTH: Env.schema.boolean.optional(),
  MICROSOFT_WEBSITE_MAIL_CLIENT_ID: Env.schema.string.optional(),
  // Whether the website reaches other providers for Private mailboxes (TunnelController).
  EMAIL_WEBSITE_TUNNEL: Env.schema.boolean.optional(),
  /** Yahoo by OAuth, for an app Yahoo has approved for mail (else: app passwords). */
  YAHOO_MAIL_CLIENT_ID: Env.schema.string.optional(),
  YAHOO_MAIL_CLIENT_SECRET: Env.schema.secret.optional(),
  /** Proton Mail through Proton's own Bridge: its program and its folder. */
  EMAIL_PROTON_BRIDGE: Env.schema.string.optional(),
  EMAIL_PROTON_FOLDER: Env.schema.string.optional(),
  /** The Proton bridge built into this server (config/email.ts, proton/). */
  PROTON_BRIDGE_IMAP_PORT: Env.schema.number.optional(),
  PROTON_BRIDGE_SMTP_PORT: Env.schema.number.optional(),
  PROTON_BRIDGE_PUBLIC_HOST: Env.schema.string.optional(),
  PROTON_BRIDGE_PUBLIC_IMAP_PORT: Env.schema.number.optional(),
  PROTON_BRIDGE_PUBLIC_SMTP_PORT: Env.schema.number.optional(),
  PROTON_BRIDGE_TLS_CERT: Env.schema.string.optional(),
  PROTON_BRIDGE_TLS_KEY: Env.schema.string.optional(),
  PROTON_API_URL: Env.schema.string.optional(),
  PROTON_APP_VERSION: Env.schema.string.optional(),

  /**
   * The Calendar tab: let subscribed calendars use links on this server's own
   * network (a calendar server in your house, say). Off: only public addresses.
   */
  CALENDAR_PRIVATE_LINKS: Env.schema.boolean.optional(),

  /*
  |----------------------------------------------------------
  | iOS app (mobile/). The team and bundle id publish the
  | associated-domains file; the APNs key sends pushes. Push
  | is off until all three APNS_* values are set.
  |----------------------------------------------------------
  */
  APPLE_TEAM_ID: Env.schema.string.optional(),
  IOS_BUNDLE_ID: Env.schema.string.optional(),
  APNS_KEY_ID: Env.schema.string.optional(),
  APNS_PRIVATE_KEY: Env.schema.secret.optional(),
  APNS_SANDBOX: Env.schema.boolean.optional(),
  IOS_LEGACY_REMEMBER_ME: Env.schema.boolean.optional(),
})
