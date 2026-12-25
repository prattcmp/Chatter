/*
|--------------------------------------------------------------------------
| Scheduled mail
|--------------------------------------------------------------------------
|
| While the web server runs, messages scheduled to send and snoozed
| messages are looked after here (app/services/mail/scheduler.ts).
|
*/

import app from '@adonisjs/core/services/app'
import Scheduler from '#services/mail/scheduler'

Scheduler.start()
app.terminating(() => Scheduler.stop())
