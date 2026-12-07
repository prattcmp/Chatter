import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig, targets } from '@adonisjs/core/logger'

/**
 * Fields hidden from pretty output (terminal and dev log file). `http`
 * holds the request logger's structured fields, which its message line
 * already shows; JSON output in production keeps them. `hostname` is
 * pino-pretty's own default, restated because `ignore` replaces it.
 */
const PRETTY_IGNORE = 'hostname,http'

const loggerConfig = defineConfig({
  /**
   * Default logger name used by ctx.logger and app logger calls.
   */
  default: 'app',

  loggers: {
    app: {
      /**
       * Toggle this logger on/off.
       */
      enabled: true,

      /**
       * Logger name shown in log records.
       */
      name: env.get('APP_NAME'),

      /**
       * Minimum level to output (trace, debug, info, warn, error, fatal).
       */
      level: env.get('LOG_LEVEL'),

      /**
       * Configure where logs are written.
       * Pretty logs in development, stdout in production. Outside
       * production, logs are also written (pretty, uncolored) to daily
       * rotated files under logs/, keeping the last 14.
       */
      transport: {
        targets: targets()
          .pushIf(!app.inProduction, targets.pretty({ ignore: PRETTY_IGNORE }))
          .pushIf(!app.inProduction, {
            target: app.makePath('start/logger/pretty_roll.js'),
            level: env.get('LOG_LEVEL'),
            options: {
              colorize: false,
              ignore: PRETTY_IGNORE,
              translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
              roll: {
                file: app.makePath(env.get('LOG_FILE', 'logs/app')),
                frequency: 'daily',
                dateFormat: 'yyyy-MM-dd',
                extension: '.log',
                mkdir: true,
                limit: { count: 14 },
              },
            },
          })
          .pushIf(app.inProduction, targets.file({ destination: 1 }))
          .toArray(),
      },
    },
  },
})

export default loggerConfig

/**
 * Inferring types for the list of loggers you have configured
 * in your application.
 */
declare module '@adonisjs/core/types' {
  export interface LoggersList extends InferLoggers<typeof loggerConfig> {}
}
