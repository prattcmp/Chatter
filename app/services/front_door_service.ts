import db from '@adonisjs/lucid/services/db'
import { transact } from '#services/database'
import encryption from '@adonisjs/core/services/encryption'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import vine from '@vinejs/vine'
import E2eeDevice from '#models/e2ee_device'
import User from '#models/user'
import { AnonymousError, inDays } from '#services/anonymous'
import DailyBudget from '#services/daily_budget'
import DefaultUserService from '#services/default_user_service'
import E2eeService from '#services/e2ee_service'
import InviteMailService from '#services/invite_mail_service'
import PassService, { type Pass } from '#services/pass_service'
import PushService from '#services/push_service'
import type { DeviceBundle } from '#shared/e2ee/keys'
import { normalizePhone } from '#shared/phone'
import { isUsernameAddress, usernameAddress } from '#shared/username'

const INVITATION_DAYS = 30
const CARD_PURPOSE = 'contact-card'

/** Who an invitation is for: an email, phone number or `@username`, or a contact card. */
export type DoorTarget = { address?: string; card?: string }

/** Invite emails each network may trigger a day (see `chatter.invites`). */
const inviteEmails = new DailyBudget(() =>
  config.get<number>('chatter.invites.emailsPerNetworkPerDay')
)

/**
 * Where accounts can be found by people who know their address. The only
 * part of chat tied to accounts: it learns that *someone* invited them.
 *
 * Answers must look the same, and take the same work, whether or not the
 * target has an account.
 */
export default class FrontDoorService {
  private static async resolve(target: DoorTarget) {
    if (target.card) {
      const card = this.readCard(target.card)
      if (!card) throw new AnonymousError(422, 'invalid')
      const user = await User.find(card.userId)
      // A card that was turned off reaches nobody, like one for a deleted account.
      const current = user && user.cardVersion === card.version
      return {
        key: `card:${card.userId}:${card.version}`,
        address: null,
        user: current ? user : null,
      }
    }
    const typed = (target.address ?? '').trim().toLowerCase()
    if (isUsernameAddress(typed)) {
      // Found the same way as an address, one query either way. A name
      // nobody has gets its own lasting decoy, and nothing is emailed.
      const username = usernameAddress(typed)
      if (!username) throw new AnonymousError(422, 'invalid')
      const user = await User.findBy('username', username.slice(1))
      return {
        key: username,
        address: null,
        user: user && !DefaultUserService.isDefault(user) ? user : null,
      }
    }
    const address = typed.includes('@')
      ? vine.helpers.isEmail(typed) && typed.length <= 254 && typed
      : normalizePhone(typed)
    if (!address) throw new AnonymousError(422, 'invalid')
    const user = await User.query()
      .where(address.includes('@') ? 'email' : 'phone', address)
      .first()
    return {
      key: address,
      address,
      user: user && !DefaultUserService.isDefault(user) ? user : null,
    }
  }

  /** Keys to encrypt an invitation with: real ones, or a lasting decoy. */
  static async lookup(input: DoorTarget & { pass: Pass }): Promise<{ bundles: DeviceBundle[] }> {
    const target = await this.resolve(input)
    await transact((trx) => PassService.spend(input.pass, trx))
    const decoy = await E2eeService.decoyFor(target.key)
    const bundles = await E2eeService.bundlesOf(target.user?.id ?? 0)
    return { bundles: bundles.length ? bundles : decoy }
  }

  /** Safe to retry with the same `ref`. */
  static async invite(
    input: DoorTarget & {
      pass: Pass
      ref: string
      envelopes: { deviceId: string; body: string }[]
    },
    from: { network?: string } = {}
  ) {
    const target = await this.resolve(input)
    const devices = await E2eeDevice.query()
      .where('userId', target.user?.id ?? 0)
      .whereNull('revokedAt')
    const idOf = new Map(devices.map((device) => [device.publicId, device.id]))

    const fresh = await transact(async (trx) => {
      if (await trx.from('chat_invitations').where('ref', input.ref).first()) return false
      await PassService.spend(input.pass, trx)
      for (const envelope of input.envelopes) {
        await trx.table('chat_invitations').insert({
          recipient_device_id: idOf.get(envelope.deviceId) ?? null,
          device_public_id: envelope.deviceId,
          ref: input.ref,
          body: envelope.body,
          expires_on: inDays(INVITATION_DAYS),
        })
      }
      return true
    })
    if (!fresh) return

    // Neither is awaited, so neither shows in how long this takes. Someone
    // who turns requests away isn't notified: only allowlisted senders get
    // through, and only their browser can tell who those are.
    if (target.user?.messageRequests === 'block') return
    if (target.user) {
      transmit.broadcast(`users/${target.user.id}`, { type: 'invitation' })
      PushService.notifyInvitation(target.user.id)
    } else if (target.address?.includes('@')) {
      // Each address has its own limits; this caps how many new addresses
      // one network can make us email in a day. The invitation still waits.
      // Only emails that actually go out count.
      const network = from.network ?? ''
      if (!inviteEmails.take(network, 1)) {
        logger.info('Chat invite email skipped: network reached its daily limit')
        return
      }
      InviteMailService.send(target.address, 'Someone')
        .then((outcome) => {
          if (outcome !== 'sent') inviteEmails.giveBack(network, 1)
        })
        .catch((error) => {
          inviteEmails.giveBack(network, 1)
          logger.warn({ err: error }, 'Chat invite not sent')
        })
    }
  }

  /**
   * Lets people you write to under your account name invite you again
   * without knowing your address. Different every time, so two cards can't
   * be recognized as the same person's, and all the same length. Each
   * carries the account's card version (see `turnOffCards`) and the day it
   * was made.
   */
  static card(user: User) {
    const id = String(user.id).padStart(12, '0')
    const version = String(user.cardVersion).padStart(6, '0')
    const day = new Date().toISOString().slice(0, 10)
    return encryption.encrypt(`c2:${id}:${version}:${day}`, { purpose: CARD_PURPOSE })
  }

  /**
   * Who a card is for. Cards from before versions (just the padded id) count
   * as version 0, so they too stop working once the owner turns cards off.
   */
  private static readCard(card: string) {
    const plain = encryption.decrypt<string>(card, CARD_PURPOSE)
    if (typeof plain !== 'string') return null
    const current = /^c2:(\d{12}):(\d{6}):\d{4}-\d{2}-\d{2}$/.exec(plain)
    if (current) return { userId: Number(current[1]), version: Number(current[2]) }
    if (/^\d{12}$/.test(plain)) return { userId: Number(plain), version: 0 }
    return null
  }

  /** Turns off every card handed out so far. New ones work as before. */
  static async turnOffCards(user: User) {
    user.cardVersion = (user.cardVersion ?? 0) + 1
    await user.save()
    return user.cardVersion
  }

  /* ------------------------------ For accounts ----------------------------- */

  static async waiting(device: E2eeDevice) {
    const rows = await db
      .from('chat_invitations')
      .where('recipient_device_id', device.id)
      .orderBy('id')
      .limit(100)
    return rows.map((r) => ({ id: r.id as number, body: r.body as string }))
  }

  /** Emptied rather than deleted, so a late retry isn't delivered twice. */
  static async ack(device: E2eeDevice, ids: number[]) {
    await db
      .from('chat_invitations')
      .where('recipient_device_id', device.id)
      .whereIn('id', ids)
      .update({ recipient_device_id: null, body: '' })
  }
}
