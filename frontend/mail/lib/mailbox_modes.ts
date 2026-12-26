/**
 * The two ways a mailbox can work, and what people are told about each. Only
 * say here what the code does.
 */
import { Cloud, Lock } from '@lucide/vue'

export type MailboxMode = 'private' | 'always-on'

export const MODES = {
  'private': {
    name: 'Private',
    icon: Lock,
    what: 'Your own devices fetch and send this mail. The Chatter server never gets the mailbox’s sign-in, and only keeps encrypted copies it can’t read.',
    cost: 'New mail comes in, and scheduled mail goes out, while Chatter runs on one of your devices.',
  },
  'always-on': {
    name: 'Always on',
    icon: Cloud,
    what: 'The Chatter server fetches and sends this mail too, so everything works while your devices are off.',
    cost: 'The server keeps the mailbox’s sign-in and sees each message as it passes through. What it stores is encrypted, and only your devices can open it.',
  },
} as const

type Account = { fetchedBy?: 'server' | 'devices'; local?: boolean }

export const modeOf = (account: Account): MailboxMode | 'this-computer' =>
  account.local ? 'this-computer' : account.fetchedBy === 'devices' ? 'private' : 'always-on'

/** Mailboxes kept on one computer, from before there were two choices: they still work. */
export const modeName = (account: Account) => {
  const mode = modeOf(account)
  return mode === 'this-computer' ? 'On this computer only' : MODES[mode].name
}
