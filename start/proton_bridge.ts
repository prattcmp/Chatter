/*
|--------------------------------------------------------------------------
| Proton bridge
|--------------------------------------------------------------------------
|
| Starts the bridge built into this server (services/mail/proton_bridge_service.ts)
| with the web server, so the Email tab can sync Proton accounts. A failure
| (a port in use, say) is logged and leaves the rest of the server running.
|
*/

import logger from '@adonisjs/core/services/logger'
import ProtonBridgeService from '#services/mail/proton_bridge_service'

if (ProtonBridgeService.enabled) {
  ProtonBridgeService.start().catch((error) =>
    logger.error({ err: error }, 'Proton bridge did not start')
  )
}
