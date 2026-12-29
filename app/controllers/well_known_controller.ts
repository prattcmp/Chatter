import config from '@adonisjs/core/services/config'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Files iOS fetches from this domain to trust the app with it.
 */
export default class WellKnownController {
  /**
   * apple-app-site-association: lets the iOS app use passkeys for this site
   * (webcredentials), receive the sign-in sheet's callback, and open magic
   * links and invite links (applinks). 404 until the team and bundle id are set.
   */
  async appleAppSiteAssociation({ response }: HttpContext) {
    const teamId = config.get<string | undefined>('chatter.ios.teamId')
    const bundleId = config.get<string | undefined>('chatter.ios.bundleId')
    if (!teamId || !bundleId) return response.notFound()

    const appId = `${teamId}.${bundleId}`
    response.header('Content-Type', 'application/json')
    return {
      webcredentials: { apps: [appId] },
      applinks: {
        details: [
          {
            appIDs: [appId],
            components: [
              // Handled by the sign-in sheet, never opened as a link.
              { '/': '/auth/app-callback', 'exclude': true },
              { '/': '/auth/magic/*' },
              // Adds an email to the account signed in in the app.
              { '/': '/settings/sign-in-email/confirm/*' },
              { '/': '/invites/stop/*' },
              { '/': '/chats' },
            ],
          },
        ],
      },
    }
  }
}
