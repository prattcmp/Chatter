/*
|--------------------------------------------------------------------------
| Scheduled mail
|--------------------------------------------------------------------------
|
| While the web server runs, messages scheduled to send and snoozed
| messages are looked after here (app/services/mail/scheduler.ts), and new
| mail is fetched for iPhones (app/services/mail/phone_mail.ts). Mail that
| was still being encrypted when the server stopped goes on being so.
|
*/

import app from '@adonisjs/core/services/app'
import PhoneMail from '#services/mail/phone_mail'
import MailSealing from '#services/mail/mail_sealing'
import Scheduler from '#services/mail/scheduler'
import logger from '@adonisjs/core/services/logger'

Scheduler.start()
PhoneMail.start()
MailSealing.resume().catch((error) => logger.warn({ err: error }, 'Sealing mail not resumed'))
app.terminating(async () => {
  await Promise.all([Scheduler.stop(), PhoneMail.stop()])
})
