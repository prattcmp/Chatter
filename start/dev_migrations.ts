/*
|--------------------------------------------------------------------------
| Development: migrations not run yet
|--------------------------------------------------------------------------
|
| After pulling, the dev server runs the new code at once, but nothing runs
| the new migrations, so pages fail with "Chatter is having trouble" for a
| missing table or column. `pnpm dev` says so when it starts, and how to fix
| it. Development only; deploys migrate on their own (deploy/release.sh).
|
*/

import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { pendingMigrations } from '#services/pending_migrations'

if (app.inDev) {
  app.ready(async () => {
    const pending = await pendingMigrations().catch(() => [])
    if (!pending.length) return
    const list = pending.map((name) => `  • ${name}`).join('\n')
    logger.warn(
      `\n\n⚠️  This database hasn't run ${pending.length} migration${pending.length === 1 ? '' : 's'}:\n${list}\n\n` +
        `   Pages that need them will fail ("Chatter is having trouble right now").\n` +
        `   Run: node ace migration:run\n`
    )
  })
}
