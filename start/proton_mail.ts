/*
|--------------------------------------------------------------------------
| Proton Mail
|--------------------------------------------------------------------------
|
| Starts Proton Mail Bridge with the web server, when this server has one
| (config/email.ts, services/mail/proton_mail/). If it won't run, that's
| logged and tried again, and the rest of the server goes on.
|
*/

import app from '@adonisjs/core/services/app'
import ProtonMail from '#services/mail/proton_mail/proton_mail_service'

if (!app.inTest) ProtonMail.start()
