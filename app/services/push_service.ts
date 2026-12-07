import { createPrivateKey, sign, type KeyObject } from 'node:crypto'
import http2 from 'node:http2'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import type User from '#models/user'
import PushRegistration from '#models/push_registration'
import { ringFor } from '#shared/chat/protocol'

/** Encrypted cookie naming this device's registration, so logout can drop it. */
const CURRENT_COOKIE = 'push_registration'

/** APNs provider tokens last an hour; Apple asks for a new one at most every 20 minutes. */
const JWT_LIFETIME_MS = 40 * 60_000

type ApnsConfig = { keyId?: string; privateKey?: string; sandbox: boolean }

/**
 * What a notification says. Deliberately nothing about the message: no
 * sender, no content, no chat. We don't know any of them.
 */
export const NEW_MESSAGE = {
  aps: { alert: { title: 'Chatter', body: 'New message' }, sound: 'default' },
}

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
  private static client: http2.ClientHttp2Session | null = null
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

  private static captured: string[] | null = null

  /** For tests: collects the APNs tokens that would be notified. */
  static fake() {
    const notified: string[] = []
    this.captured = notified
    const restore = () => {
      this.captured = null
    }
    return { notified, restore }
  }

  /* ----------------------------- Registrations ----------------------------- */

  /**
   * Records this device's APNs token for `user`. A token belongs to one
   * device, so if another account registered it before (someone else signed
   * in on this phone earlier), it moves to `user`, without their chats.
   */
  static async register(ctx: HttpContext, user: User, apnsToken: string) {
    await PushRegistration.query().where({ apnsToken }).whereNot('userId', user.id).delete()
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
    if (id) await PushRegistration.query().where('id', id).delete()
    ctx.response.clearCookie(CURRENT_COOKIE)
  }

  /**
   * Stops notifications to every other device of `user`, keeping this one.
   * Used when other sessions are signed out (SessionVersionService.bump).
   */
  static async revokeOthers(ctx: HttpContext, user: User) {
    const current = Number(ctx.request.encryptedCookie(CURRENT_COOKIE)) || 0
    await PushRegistration.query().where('userId', user.id).whereNot('id', current).delete()
  }

  /* -------------------------------- Sending -------------------------------- */

  /**
   * Tells a user's phones that someone new wrote to them. Returns at once;
   * delivery happens in the background.
   */
  static notifyInvitation(userId: number) {
    if (!this.enabled) return
    this.inBackground(async () => this.sendAll(await PushRegistration.query().where({ userId })))
  }

  /** Tells the phone that asked about this mailbox, if `ring` is right for message `ref`. */
  static notifyMailbox(mailboxId: string, ref: string, ring: string) {
    if (!this.enabled) return
    this.inBackground(async () => {
      const row = await db.from('mailbox_notifications').where('mailbox_id', mailboxId).first()
      if (!row || ringFor(row.ring_key, ref) !== ring) return
      await this.sendAll(await PushRegistration.query().where('id', row.registration_id))
    })
  }

  private static inBackground(work: () => Promise<void>) {
    work().catch((error) => this.warn(error))
  }

  /** Database errors quote their values, so log only what kind it was. */
  private static warn(error: Error & { code?: string }) {
    logger.warn({ name: error.name, code: error.code }, 'Push notification not sent')
  }

  private static async sendAll(registrations: PushRegistration[]) {
    const body = JSON.stringify(NEW_MESSAGE)
    const results = await Promise.allSettled(registrations.map((r) => this.send(r, body)))
    for (const result of results) if (result.status === 'rejected') this.warn(result.reason)
  }

  private static async send(registration: PushRegistration, body: string) {
    if (this.captured) {
      this.captured.push(registration.apnsToken)
      return
    }
    const settings = this.settings()!
    const { status, reason } = await this.post(settings, registration.apnsToken, body)
    if (status === 200) return

    // The app was deleted or the token is otherwise dead: stop using it.
    if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered') {
      await registration.delete()
      return
    }
    if (reason === 'ExpiredProviderToken') this.jwt = null
    logger.warn({ status, reason }, 'APNs refused a notification')
  }

  private static post(
    settings: NonNullable<ReturnType<typeof PushService.settings>>,
    deviceToken: string,
    body: string
  ) {
    return new Promise<{ status: number; reason?: string }>((resolve, reject) => {
      const request = this.connection(settings.sandbox).request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        'authorization': `bearer ${this.providerToken(settings)}`,
        'apns-topic': settings.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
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
      request.end(body)
    })
  }

  /** One HTTP/2 connection to APNs, reopened if it drops. */
  private static connection(sandbox: boolean) {
    if (!this.client || this.client.closed || this.client.destroyed) {
      const host = sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com'
      const client = http2.connect(`https://${host}`)
      client.on('error', (error) => logger.warn({ err: error }, 'APNs connection error'))
      client.on('close', () => {
        if (this.client === client) this.client = null
      })
      client.unref()
      this.client = client
    }
    return this.client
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
