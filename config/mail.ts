import env from '#start/env'
import { defineConfig, transports } from '@adonisjs/mail'

// SMTP auth is optional: local catchers like Mailpit don't need it.
const smtpUser = env.get('SMTP_USERNAME')

const mailConfig = defineConfig({
  default: 'smtp',

  /**
   * The default sender's email address and name. It is used when
   * no sender is explicitly defined for an email.
   */
  from: {
    address: env.get('MAIL_FROM_ADDRESS', 'no-reply@example.com'),
    name: env.get('MAIL_FROM_NAME', 'Chatter'),
  },

  /**
   * The globals are shared with all the templates rendered using the
   * configured template engine.
   */
  globals: {
    brandName: env.get('MAIL_FROM_NAME', 'Chatter'),
  },

  mailers: {
    /**
     * Any SMTP server works (Postmark, SES, Resend, Mailpit, ...).
     * When SMTP_HOST is unset, MagicLinkService logs links instead
     * of sending them (development only).
     */
    smtp: transports.smtp({
      host: env.get('SMTP_HOST', 'localhost'),
      port: env.get('SMTP_PORT', 587),
      ...(smtpUser
        ? {
            auth: {
              type: 'login' as const,
              user: smtpUser,
              pass: env.get('SMTP_PASSWORD')?.release() ?? '',
            },
          }
        : {}),
    }),
  },
})

export default mailConfig

declare module '@adonisjs/mail/types' {
  export interface MailersList extends InferMailers<typeof mailConfig> {}
}
