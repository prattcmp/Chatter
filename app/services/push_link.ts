import { createHmac } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import env from '#start/env'

const PURPOSE = 'mailbox-push'

/**
 * How a mailbox is linked to the phone it notifies (M-B), without a link
 * to the account: by a keyed hash of the phone's APNs token, and the token
 * itself encrypted with a fresh IV. Without APP_KEY, neither can be matched
 * to `push_registrations`, so a copy of the database or a backup doesn't
 * say whose chats these are.
 */
export const pushTokenKey = (token: string) =>
  createHmac('sha256', env.get('APP_KEY').release())
    .update(`chatter/mailbox-push\n${token}`)
    .digest('hex')

export const sealPushToken = (token: string) => encryption.encrypt(token, undefined, PURPOSE)

export const openPushToken = (sealed: string) => encryption.decrypt<string>(sealed, PURPOSE)
