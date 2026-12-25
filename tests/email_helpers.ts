import type { Group } from '@japa/runner/core'
import User from '#models/user'
import MailAccount from '#models/mail/mail_account'
import DefaultUserService from '#services/default_user_service'
import { drainBackground } from '#services/mail/background'
import { storeRawMessage } from '#services/mail/mail_store'
import { overrideConfig, resetDatabase } from '#tests/helpers'
import { startSmtpServer } from '#tests/smtp'

/**
 * A post office on this machine: an SMTP server that puts mail for people
 * with a mail account in the test straight into their Inbox, as if it had
 * gone out and come back over IMAP. `received` is everything sent.
 */
let postOffice: Awaited<ReturnType<typeof startPostOffice>> | null = null

async function startPostOffice() {
  return startSmtpServer({
    async onMail(mail) {
      for (const address of mail.to) {
        const account = await MailAccount.findBy('emailAddress', address)
        if (account) {
          await storeRawMessage(account.userId, mail.raw, { folder: 'inbox', source: 'imap' })
        }
      }
    },
  })
}

/** Everything sent through the post office in this test. */
export const posted = () => postOffice!.received

/** Each test starts with an empty database, sign-in off, and a post office. */
export function freshMail(group: Group) {
  group.each.setup(async () => {
    const restore = overrideConfig('chatter.auth.enabled', false)
    await resetDatabase()
    postOffice = await startPostOffice()
    return async () => {
      // Work left running after a request (rules, IMAP writes) finishes first.
      await drainBackground()
      await postOffice!.close()
      restore()
    }
  })
}

/** Gives someone a mail account that sends through the post office. */
async function openAccount(user: User, emailAddress: string) {
  await MailAccount.create({
    userId: user.id,
    emailAddress,
    displayName: user.fullName,
    isDefault: true,
    smtpHost: '127.0.0.1',
    smtpPort: postOffice!.port,
    smtpSecure: false,
  })
  return user
}

/** The one user with sign-in off. `account: false` leaves their mail to the test. */
export async function localUser(options: { account?: boolean } = {}) {
  const user = await DefaultUserService.create('Ada Lovelace')
  return options.account === false ? user : openAccount(user, 'ada@example.com')
}

/** Someone else here, with a mail account of their own. */
export async function person(email: string, fullName: string | null = null) {
  const user = await User.firstOrCreate({ email }, { fullName })
  return (await MailAccount.findBy('emailAddress', email)) ? user : openAccount(user, email)
}

/** Sends the local account's mail through another SMTP server instead. */
export async function sendThrough(port: number) {
  await MailAccount.query().where('emailAddress', 'ada@example.com').update({ smtpPort: port })
}

/** The mail account someone's test mail came to. */
export async function accountOf(user: User) {
  const account = await MailAccount.findByOrFail('userId', user.id)
  return account.id
}
