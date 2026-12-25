import env from '#start/env'
import { DESKTOP_ORIGIN } from '#services/client_request'

/**
 * Local mail mode: this server run by the desktop app as its own mail
 * engine, for mailboxes kept on that computer (services/local_mail_mode.ts).
 * It serves only the Email tab's data, on loopback, to the app holding the
 * token; the Chatter server never hears of these mailboxes.
 */
export default {
  enabled: env.get('CHATTER_LOCAL_MAIL', false),
  /** Sent by the desktop app as `Authorization: Bearer …`; new each launch. */
  token: env.get('LOCAL_MAIL_TOKEN')?.release() ?? '',
  /** The one origin allowed to call it. */
  origin: env.get('LOCAL_MAIL_ORIGIN', DESKTOP_ORIGIN),
  /** The name the engine's one user goes by (mail sent "from" it falls back to this). */
  name: env.get('LOCAL_MAIL_NAME', 'Me'),
}
