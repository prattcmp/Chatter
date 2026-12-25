import env from '#start/env'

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

  /** Messages per page in a folder. */
  pageSize: 50,
}

export default emailConfig
