/*
|--------------------------------------------------------------------------
| Local mail mode: stopping promptly
|--------------------------------------------------------------------------
|
| The desktop app stops its mail engine on quit (desktop/src/engine.ts).
| Its pages keep connections open between requests, and the HTTP server
| waits for every one to close before it stops: let go of them at once.
|
*/

import app from '@adonisjs/core/services/app'
import server from '@adonisjs/core/services/server'
import LocalMailMode from '#services/local_mail_mode'

if (LocalMailMode.enabled) {
  app.terminating(() => {
    server.getNodeServer()?.closeAllConnections()
  })
}
