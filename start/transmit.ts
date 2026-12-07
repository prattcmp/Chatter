/*
|--------------------------------------------------------------------------
| Transmit (server-sent events) channel authorization
|--------------------------------------------------------------------------
|
| Each user has one private channel, `users/:id`. The subscribe route is
| behind the auth middleware (start/routes.ts), so `ctx.auth.user` is set.
|
*/

import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'

transmit.authorize<{ id: string }>('users/:id', (ctx: HttpContext, { id }) => {
  return ctx.auth.user?.id === Number(id)
})
