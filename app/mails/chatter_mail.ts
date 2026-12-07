import app from '@adonisjs/core/services/app'
import { BaseMail } from '@adonisjs/mail'

/**
 * Base class for Chatter's transactional emails. Templates wrap their content
 * in the `@email.layout` component (resources/views/components/email), which
 * shows the logo from `cid:chatter-logo`; `view()` attaches that image.
 *
 * The logo is embedded rather than linked so it shows even when APP_URL isn't
 * reachable from the reader's mail client (self-hosted or local installs).
 */
export default abstract class ChatterMail extends BaseMail {
  static LOGO_CID = 'chatter-logo'

  /**
   * Renders `emails/<name>.edge` as HTML and `emails/<name>_text.edge` as the
   * plain-text part, both with `data`.
   */
  protected view(name: string, data: Record<string, unknown>) {
    this.message
      .htmlView(`emails/${name}`, data)
      .textView(`emails/${name}_text`, data)
      .embed(app.makePath('resources/emails/chatter-logo.png'), ChatterMail.LOGO_CID)
  }
}
