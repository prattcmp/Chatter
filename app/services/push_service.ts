import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import http2 from 'node:http2'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { sqlTime } from '#services/database'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import PushRegistration from '#models/push_registration'
import { ringFor } from '#shared/chat/protocol'
import { openPushToken, pushTokenKey } from '#services/push_link'

/** Encrypted cookie naming this device's registration, so logout can drop it. */
const CURRENT_COOKIE = 'push_registration'

/** APNs provider tokens last an hour; Apple asks for a new one at most every 20 minutes. */
const JWT_LIFETIME_MS = 40 * 60_000

type ApnsConfig = { keyId?: string; privateKey?: string; sandbox: boolean }

/**
 * What a notification says, as far as we know. Deliberately nothing about
 * the message: no sender, no content, no chat. We don't know any of them.
 */
export const NEW_MESSAGE = {
  aps: { alert: { title: 'Chatter', body: 'New message' }, sound: 'default' },
}

/**
 * A first message from someone new. No chat to name, so the notification
 * extension only counts it on the app's icon (NotificationService.swift).
 */
export const INVITATION = { aps: { ...NEW_MESSAGE.aps, 'mutable-content': 1 } }

/**
 * A new message in a chat the phone asked about. `ref` and `ring` let the app
 * open that chat when tapped: it finds the chat whose ring key turns `ref`
 * into `ring`. Both are new with every message, so neither Apple nor anyone
 * else can tell two notifications came from the same chat.
 *
 * Nothing about the message itself goes with it, not even sealed: no
 * sender, no text. `mutable-content` wakes the phone's notification
 * extension, which works out the chat the same way, groups its
 * notifications, sets up the reminders for unread messages and counts the
 * chat on the app's icon (NotificationService.swift).
 */
export const mailboxMessage = (ref: string, ring: string) => ({
  aps: { ...NEW_MESSAGE.aps, 'mutable-content': 1 },
  ref,
  ring,
})

/**
 * New mail for the Email tab: wakes the iPhone app for a moment, unseen and
 * unheard, to fetch it (MailInBackground.swift). Says nothing else, not even
 * how much came.
 */
export const NEW_MAIL = { aps: { 'content-available': 1 }, mail: 1 }

/**
 * An email its owner's devices were to send, and none has: a tap opens the
 * app, which sends it. Apple gets no more than this.
 */
export const READY_TO_SEND = {
  aps: {
    alert: { title: 'Chatter', body: 'An email is ready to go. Open Chatter to send it.' },
    sound: 'default',
  },
}

type Payload = {
  aps:
    | ({ alert: { title: string; body: string }; sound: string } & { 'mutable-content'?: number })
    | typeof NEW_MAIL.aps
  ref?: string
  ring?: string
  mail?: number
}

/** Whether a notification only wakes the app, which APNs has to be told. */
const silent = (payload: Payload) => 'content-available' in payload.aps

/**
 * Builds an APNs provider token (ES256 JWT). Exported for tests.
 */
export function apnsJwt(teamId: string, keyId: string, key: KeyObject, issuedAt: number) {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: issuedAt })}`
  // JWS wants the raw r||s signature, not DER.
  const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' })
  return `${input}.${signature.toString('base64url')}`
}

/**
 * Push notifications to the iOS app over APNs.
 *
 * Off (every call a no-op) until the team id, bundle id and APNs key are
 * configured. Sending is never awaited by requests, so a slow or failing
 * APNs never delays a message.
 */
export default class PushService {
  private static clients = new Map<string, http2.ClientHttp2Session>()
  /** The environment APNs accepted after a BadDeviceToken, if it wasn't the configured one. */
  private static sandbox: boolean | null = null
  private static jwt: { value: string; at: number } | null = null
  private static key: KeyObject | null = null

  private static settings() {
    const teamId = config.get<string | undefined>('chatter.ios.teamId')
    const bundleId = config.get<string | undefined>('chatter.ios.bundleId')
    const apns = config.get<ApnsConfig>('chatter.ios.apns')
    if (!teamId || !bundleId || !apns.keyId || !apns.privateKey) return null
    return {
      teamId,
      bundleId,
      keyId: apns.keyId,
      privateKey: apns.privateKey,
      sandbox: apns.sandbox,
    }
  }

  static get enabled() {
    return this.captured !== null || this.settings() !== null
  }

  private static captured: {
    notified: string[]
    sent: { token: string; payload: Payload }[]
  } | null = null

  /** For tests: collects the APNs tokens that would be notified, and what they'd be sent. */
  static fake() {
    const captured = { notified: [] as string[], sent: [] as { token: string; payload: Payload }[] }
    this.captured = captured
    const restore = () => {
      this.captured = null
    }
    return { ...captured, restore }
  }

  /* ----------------------------- Registrations ----------------------------- */

  /**
   * Records this device's APNs token for `user`. A token belongs to one
   * device, so if another account registered it before (someone else signed
   * in on this phone earlier), it moves to `user`, without their chats.
   * That account is told at its next sign-in (`pushTakenAt`).
   */
  static async register(ctx: HttpContext, user: User, apnsToken: string) {
    const taken = await PushRegistration.query().where({ apnsToken }).whereNot('userId', user.id)
    if (taken.length) {
      await db
        .from('users')
        .whereIn(
          'id',
          taken.map((row) => row.userId)
        )
        .update({ push_taken_at: sqlTime(DateTime.utc()) })
      await PushRegistration.query().where({ apnsToken }).whereNot('userId', user.id).delete()
      // Their chats stop notifying this phone too.
      await this.forgetMailboxes([apnsToken])
    }
    const registration = await PushRegistration.updateOrCreate(
      { apnsToken },
      { apnsToken, userId: user.id }
    )
    ctx.response.encryptedCookie(CURRENT_COOKIE, registration.id, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: '400 days',
    })
  }

  /** Stops notifications to this device (signing out, or turned off in the app). */
  static async unregisterCurrent(ctx: HttpContext) {
    const id = Number(ctx.request.encryptedCookie(CURRENT_COOKIE)) || null
    if (id) await this.drop(PushRegistration.query().where('id', id))
    ctx.response.clearCookie(CURRENT_COOKIE)
  }

  /**
   * Stops notifications to every other device of `user`, keeping this one.
   * Used when other sessions are signed out (SessionVersionService.bump).
   */
  static async revokeOthers(ctx: HttpContext, user: User) {
    const current = Number(ctx.request.encryptedCookie(CURRENT_COOKIE)) || 0
    await this.drop(PushRegistration.query().where('userId', user.id).whereNot('id', current))
  }

  /** Deletes registrations, and the chats that notify their phones. */
  private static async drop(query: ReturnType<typeof PushRegistration.query>) {
    const rows: PushRegistration[] = await query.clone()
    await query.delete()
    await this.forgetMailboxes(rows.map((r) => r.apnsToken))
  }

  /** Chats stop notifying these phones (see app/services/push_link.ts). */
  static async forgetMailboxes(tokens: string[]) {
    if (!tokens.length) return
    await db.from('mailbox_pushes').whereIn('token_key', tokens.map(pushTokenKey)).delete()
  }

  /* -------------------------------- Sending -------------------------------- */

  /**
   * Tells a user's phones that someone new wrote to them. Returns at once;
   * delivery happens in the background.
   */
  static notifyInvitation(userId: number) {
    if (!this.enabled) return
    this.inBackground(async () =>
      this.sendAll(await PushRegistration.query().where({ userId }), INVITATION)
    )
  }

  /** Tells the phone that asked about this mailbox, if `ring` is right for message `ref`. */
  static notifyMailbox(mailboxId: string, ref: string, ring: string) {
    if (!this.enabled) return
    this.inBackground(async () => {
      const row = await db.from('mailbox_pushes').where('mailbox_id', mailboxId).first()
      if (!row || ringFor(row.ring_key, ref) !== ring) return
      const registrations = await PushRegistration.query().where(
        'apnsToken',
        openPushToken(row.token_sealed) ?? ''
      )
      // The phone isn't registered anymore (signed out, or its app deleted).
      if (!registrations.length) {
        await db.from('mailbox_pushes').where('token_key', row.token_key).delete()
        return
      }
      await this.sendAll(registrations, mailboxMessage(ref, ring))
    })
  }

  /** Wakes a user's phones to fetch new mail (PhoneMail decides when). */
  static async wakeForMail(userId: number) {
    if (!this.enabled) return
    await this.sendAll(await PushRegistration.query().where({ userId }), NEW_MAIL)
  }

  /** Tells a user's phones that an email waits for them to send it (SealedOutbox). */
  static async readyToSend(userId: number) {
    if (!this.enabled) return
    await this.sendAll(await PushRegistration.query().where({ userId }), READY_TO_SEND)
  }

  private static inBackground(work: () => Promise<void>) {
    work().catch((error) => this.warn(error))
  }

  /** Database errors quote their values, so log only what kind it was. */
  private static warn(error: Error & { code?: string }) {
    logger.warn({ name: error.name, code: error.code }, 'Push notification not sent')
  }

  private static async sendAll(registrations: PushRegistration[], payload: Payload) {
    const results = await Promise.allSettled(registrations.map((r) => this.send(r, payload)))
    for (const result of results) if (result.status === 'rejected') this.warn(result.reason)
  }

  private static async send(registration: PushRegistration, payload: Payload) {
    if (this.captured) {
      this.captured.notified.push(registration.apnsToken)
      this.captured.sent.push({ token: registration.apnsToken, payload })
      return
    }
    const settings = this.settings()!
    const sandbox = this.sandbox ?? settings.sandbox
    let { status, reason } = await this.post(settings, sandbox, registration.apnsToken, payload)

    // BadDeviceToken also means "wrong environment": TestFlight and App Store
    // builds get production tokens, Xcode builds get sandbox ones. Try the
    // other one before calling the token dead, and stick with it if it works.
    if (reason === 'BadDeviceToken') {
      const other = await this.post(settings, !sandbox, registration.apnsToken, payload)
      if (other.status === 200) {
        if (this.sandbox === null) {
          logger.warn(
            { configured: settings.sandbox ? 'sandbox' : 'production' },
            'APNs tokens belong to the other environment; check APNS_SANDBOX'
          )
        }
        this.sandbox = !sandbox
        return
      }
      ;({ status, reason } = other)
    }
    if (status === 200) return

    // The app was deleted or the token is otherwise dead: stop using it.
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
      logger.info({ status, reason }, 'Dropping a dead APNs token')
      await registration.delete()
      await this.forgetMailboxes([registration.apnsToken])
      return
    }
    if (reason === 'ExpiredProviderToken') this.jwt = null
    logger.warn({ status, reason }, 'APNs refused a notification')
  }

  private static post(
    settings: NonNullable<ReturnType<typeof PushService.settings>>,
    sandbox: boolean,
    deviceToken: string,
    payload: Payload
  ) {
    return new Promise<{ status: number; reason?: string }>((resolve, reject) => {
      const request = this.connection(sandbox).request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        'authorization': `bearer ${this.providerToken(settings)}`,
        'apns-topic': settings.bundleId,
        // Apple refuses a silent one at an alert's priority.
        'apns-push-type': silent(payload) ? 'background' : 'alert',
        'apns-priority': silent(payload) ? '5' : '10',
        'content-type': 'application/json',
      })
      let status = 0
      let data = ''
      request.setEncoding('utf8')
      request.on('response', (headers) => (status = Number(headers[':status'])))
      request.on('data', (chunk) => (data += chunk))
      request.on('end', () => {
        let reason: string | undefined
        try {
          reason = data ? JSON.parse(data).reason : undefined
        } catch {}
        resolve({ status, reason })
      })
      request.on('error', reject)
      request.setTimeout(10_000, () => request.close(http2.constants.NGHTTP2_CANCEL))
      request.end(JSON.stringify(payload))
    })
  }

  /** One HTTP/2 connection per APNs environment, reopened if it drops. */
  private static connection(sandbox: boolean) {
    const host = sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
    const open = this.clients.get(host)
    if (open && !open.closed && !open.destroyed) return open
    const client = http2.connect(`https://${host}`)
    client.on('error', (error) => logger.warn({ err: error }, 'APNs connection error'))
    client.on('close', () => {
      if (this.clients.get(host) === client) this.clients.delete(host)
    })
    client.unref()
    this.clients.set(host, client)
    return client
  }

  private static providerToken(settings: NonNullable<ReturnType<typeof PushService.settings>>) {
    const now = Date.now()
    if (!this.jwt || now - this.jwt.at > JWT_LIFETIME_MS) {
      this.key ??= createPrivateKey(settings.privateKey)
      const value = apnsJwt(settings.teamId, settings.keyId, this.key, Math.floor(now / 1000))
      this.jwt = { value, at: now }
    }
    return this.jwt.value
  }
}
