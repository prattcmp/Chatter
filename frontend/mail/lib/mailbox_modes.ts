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
    what: 'Your own devices fetch, sort and send this mail. The Chatter server never gets the mailbox’s sign-in. It only passes sealed pieces between your devices, and can’t tell what’s in them, not even who wrote or when.',
    cost: 'You sign in to the mailbox on each device. New mail comes in, and scheduled mail goes out, while Chatter runs on one of them.',
  },
  'always-on': {
    name: 'Always on',
    icon: Cloud,
    what: 'The Chatter server fetches and sends this mail too, so everything works while your devices are off.',
    cost: 'The server keeps the mailbox’s sign-in and sees each message as it passes through. What it stores is encrypted, and only your devices can open it.',
  },
} as const

type Account = { private?: boolean; local?: boolean }

export const modeOf = (account: Account): MailboxMode | 'this-computer' =>
  account.local ? 'this-computer' : account.private ? 'private' : 'always-on'

/** Mailboxes kept on one computer, from before there were two choices: they still work. */
export const modeName = (account: Account) => {
  const mode = modeOf(account)
  return mode === 'this-computer' ? 'On this computer only' : MODES[mode].name
}
