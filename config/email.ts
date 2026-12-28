import app from '@adonisjs/core/services/app'
import env from '#start/env'

/**
 * Whether Gmail is offered by Google's sign-in (Always on, and Private on the
 * website). False until Google verifies the app for the restricted Gmail
 * scope: Gmail is then added with an app password only (GmailMailService).
 * Mailboxes already signed in with Google go on refreshing their tokens.
 */
const gmailOAuth = env.get('GOOGLE_MAIL_OAUTH', true)

/**
 * The Email tab: people's own mail accounts, read over IMAP and sent through
 * SMTP. (config/mail.ts is for the mail Chatter itself sends.)
 */
const emailConfig = {
  /**
   * Whether an IMAP or SMTP server may be on this machine or its network.
   * Off once people sign in: a stranger's account could otherwise reach
   * into the server's own network. On for the single-user mode, so a mail
   * server at home works.
   */
  privateServers: env.get('EMAIL_PRIVATE_SERVERS', !env.get('AUTH_ENABLED', false)),

  /**
   * Pictures from elsewhere and one-click unsubscribe links are fetched by
   * this server, and only from the public internet (services/mail/safe_fetch.ts).
   * The tests turn this on to reach servers on the same machine.
   */
  fetchPrivateAddresses: env.get('EMAIL_FETCH_PRIVATE', false),

  /**
   * Local AI for mail rules (services/mail/local_ai.ts): Qwen models run on
   * this machine. Downloading needs a few GB of disk. With sign-in on,
   * people can't start downloads from the app unless LOCAL_AI_DOWNLOADS is
   * true; `node ace ai:download <model>` always can.
   */
  ai: {
    enabled: env.get('LOCAL_AI_ENABLED', true),
    downloads: env.get('LOCAL_AI_DOWNLOADS', !env.get('AUTH_ENABLED', false)),
    modelsPath: env.get('LOCAL_AI_MODELS_PATH', 'tmp/models'),
  },

  /**
   * How often (in minutes) this server checks for new mail by itself, for
   * people whose iPhone app fetches mail while it's closed. 0: never.
   */
  checkMinutes: env.get('EMAIL_CHECK_MINUTES', 5),

  /**
   * Gmail, Microsoft 365 and Yahoo by OAuth (services/mail/mail_oauth_service.ts).
   * Each is offered only with an id and secret: their own, or else the
   * social-login app's (config/ally.ts). Their redirect URI is
   * APP_URL/mail/oauth/<provider>/callback.
   */
  oauth: {
    google: {
      clientId: env.get('GOOGLE_MAIL_CLIENT_ID') ?? env.get('GOOGLE_CLIENT_ID', ''),
      clientSecret:
        env.get('GOOGLE_MAIL_CLIENT_SECRET')?.release() ??
        env.get('GOOGLE_CLIENT_SECRET')?.release() ??
        '',
      /** Shown as a way to connect (GOOGLE_MAIL_OAUTH). The id and secret stay for existing ones. */
      offered: gmailOAuth,
    },
    microsoft: {
      clientId: env.get('MICROSOFT_MAIL_CLIENT_ID') ?? env.get('MICROSOFT_CLIENT_ID', ''),
      clientSecret:
        env.get('MICROSOFT_MAIL_CLIENT_SECRET')?.release() ??
        env.get('MICROSOFT_CLIENT_SECRET')?.release() ??
        '',
      tenant: env.get('MICROSOFT_TENANT', 'common'),
    },
    /**
     * Only for a server whose Yahoo app has been given mail access: Yahoo
     * decides that, on request. Without these, Yahoo Mail is still offered,
     * with an app password (services/mail/yahoo_mail_service.ts).
     */
    yahoo: {
      clientId: env.get('YAHOO_MAIL_CLIENT_ID', ''),
      clientSecret: env.get('YAHOO_MAIL_CLIENT_SECRET')?.release() ?? '',
    },
  },

  /**
   * The website, for Private mailboxes: people sign in to Gmail or Microsoft
   * 365 in their browser, which fetches and sends their mail itself
   * (frontend/mail/lib/website_mail.ts). Only a client id each, no secret.
   * The return address is APP_URL/mail-signed-in.html. Without ids of their
   * own, the same apps as Always on mailboxes: a Google web client and a
   * Microsoft app registration can take this return address too (README).
   */
  website: {
    google: gmailOAuth
      ? env.get('GOOGLE_WEBSITE_MAIL_CLIENT_ID') ||
        env.get('GOOGLE_MAIL_CLIENT_ID') ||
        env.get('GOOGLE_CLIENT_ID') ||
        null
      : null,
    microsoft:
      env.get('MICROSOFT_WEBSITE_MAIL_CLIENT_ID') ||
      env.get('MICROSOFT_MAIL_CLIENT_ID') ||
      env.get('MICROSOFT_CLIENT_ID') ||
      null,
    /**
     * Any other provider: the page signs in to its mail server through this
     * one, which only passes encrypted bytes along
     * (controllers/mail/tunnel_controller.ts). False takes the choice away,
     * at once; mail that's already here stays.
     */
    imap: env.get('EMAIL_WEBSITE_TUNNEL', true),
  },

  /**
   * The Proton bridge (proton/, services/mail/proton_bridge_service.ts).
   * The Email tab reaches it on loopback ports; with a public host and a
   * TLS certificate, people's own mail apps can use it too.
   *
   * Not 1143/1025: those are Proton's own Bridge's ports and the desktop
   * app's (desktop/src/proton.ts), and 1025 is the dev SMTP catcher's, all
   * of which can run on the same machine as a development server.
   *
   * Not offered: real Proton limited an account that signed in through it
   * (2026-12-25), so it stays off until Proton approves Chatter as a client.
   * Tests turn it on with overrideConfig to keep the code working.
   */
  proton: {
    enabled: false,
    imapPort: env.get('PROTON_BRIDGE_IMAP_PORT', env.get('NODE_ENV') === 'test' ? 0 : 21143),
    smtpPort: env.get('PROTON_BRIDGE_SMTP_PORT', env.get('NODE_ENV') === 'test' ? 0 : 21025),
    publicHost: env.get('PROTON_BRIDGE_PUBLIC_HOST'),
    publicImapPort: env.get('PROTON_BRIDGE_PUBLIC_IMAP_PORT', 993),
    publicSmtpPort: env.get('PROTON_BRIDGE_PUBLIC_SMTP_PORT', 465),
    tlsCert: env.get('PROTON_BRIDGE_TLS_CERT'),
    tlsKey: env.get('PROTON_BRIDGE_TLS_KEY'),
    apiUrl: env.get('PROTON_API_URL'),
    appVersion: env.get('PROTON_APP_VERSION'),
  },

  /**
   * Proton Mail, through Proton's own Bridge running on this server
   * (services/mail/proton_mail/, README "Proton Mail"). Offered to
   * everyone here once there's a Bridge to run. It signs in to Proton and
   * decrypts their mail on this server, so it's Always on only.
   */
  protonMail: {
    /** The path of Bridge's own program, "bridge" (not its launcher). */
    bridge: env.get('EMAIL_PROTON_BRIDGE') || null,
    /** Bridge's folder: whole mailboxes, encrypted. The key to it needs APP_KEY. */
    folder: env.get('EMAIL_PROTON_FOLDER') || app.tmpPath('proton-bridge'),
  },

  /** Messages per page in a folder. */
  pageSize: 50,
}

export default emailConfig
