/*
|--------------------------------------------------------------------------
| Scheduled mail
|--------------------------------------------------------------------------
|
| While the web server runs, messages scheduled to send and snoozed
| messages are looked after here (app/services/mail/scheduler.ts), and new
| mail is fetched for iPhones (app/services/mail/phone_mail.ts).
|
*/

import app from '@adonisjs/core/services/app'
import PhoneMail from '#services/mail/phone_mail'
import Scheduler from '#services/mail/scheduler'

Scheduler.start()
PhoneMail.start()
app.terminating(async () => {
  await Promise.all([Scheduler.stop(), PhoneMail.stop()])
})
