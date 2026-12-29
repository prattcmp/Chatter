import type { HttpContext } from '@adonisjs/core/http'
import DefaultUserService from '#services/default_user_service'
import E2eeService, { DEVICE_HEADER, DEVICE_TOKEN_HEADER, E2eeError } from '#services/e2ee_service'
import SessionVersionService, { INTENDED_KEY } from '#services/session_version_service'
import PasswordAuthService from '#services/password_auth_service'
import { safeAppPath } from '#shared/safe_url'
import {
  deviceValidator,
  identityValidator,
  prekeysValidator,
  unlockMethodValidator,
} from '#validators/e2ee'

/**
 * Key management for end-to-end encryption: the user's identity and its
 * wrapped backup, and each browser's keys for receiving invitations. Everything here is public keys or ciphertext.
 */
export default class EncryptionController {
  /**
   * Destructive changes (replacing the identity, removing an unlock method
   * or another device) need a recent "confirm it's you", like other
   * security changes. Not applicable when auth is disabled.
   *
   * `explicit`: a recent sign-in doesn't count, only the "confirm it's you"
   * step itself (replacing a forgotten password; see isExplicitlyConfirmed).
   */
  private needsConfirmation(ctx: HttpContext, fallback = '/chats', { explicit = false } = {}) {
    if (DefaultUserService.isActive()) return false
    const confirmed = explicit
      ? SessionVersionService.isExplicitlyConfirmed(ctx)
      : SessionVersionService.isRecentlyConfirmed(ctx)
    if (confirmed) return false
    // Where to come back to after confirming: the page that asked (a path on
    // this site, e.g. Mail with a marker to resume a reset), else `fallback`.
    const asked = safeAppPath(ctx.request.input('returnTo'))
    ctx.session.put(INTENDED_KEY, asked && asked.length <= 2048 ? asked : fallback)
    // Replacing a forgotten password: the confirm page leads with the other ways.
    const confirmUrl = '/settings/security/confirm' + (explicit ? '?forgot=1' : '')
    ctx.response.forbidden({ error: 'confirm', confirmUrl })
    return true
  }

  private async handle<T>(ctx: HttpContext, work: () => Promise<T>) {
    try {
      return await work()
    } catch (error) {
      if (error instanceof E2eeError)
        return ctx.response.status(error.status).send({ error: error.message })
      throw error
    }
  }

  async identity(ctx: HttpContext) {
    return E2eeService.identityState(ctx.auth.getUserOrFail())
  }

  /**
   * A nonce for creating the account password while turning on encryption.
   * Adding a password is a security change (someone at a borrowed session
   * could otherwise add one and keep access), so it needs a recent
   * confirmation; asking for the nonce first lets the browser find out
   * before it shows the recovery key.
   *
   * `replace`: the account has a password the user forgot. Setting up (or
   * resetting) encryption replaces every key that password unlocked, so a
   * new one can replace it too, behind the same confirmation. Without this,
   * an account that got its password at its first setup (phone and email
   * accounts start without one) could never reset encryption again.
   */
  async passwordChallenge(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const replace = ctx.request.input('replace') === true
    if (user.hasPassword && !replace) {
      return ctx.response.conflict({ error: 'You already have a password' })
    }
    // Replacing skips the old password, so only a fresh confirmation will do.
    if (this.needsConfirmation(ctx, '/chats', { explicit: replace })) return
    return PasswordAuthService.issue(ctx.session, 'set')
  }

  /**
   * Asked before a reset starts, so the "confirm it's you" detour happens
   * before anything is typed or a recovery key is shown: a full page load
   * there would lose both. `explicit` for replacing a forgotten password,
   * which a recent sign-in doesn't cover (see passwordChallenge).
   */
  async confirmCheck(ctx: HttpContext) {
    const explicit = ctx.request.input('explicit') === true
    if (this.needsConfirmation(ctx, '/chats', { explicit })) return
    return { ok: true }
  }

  async setIdentity(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const { login, ...payload } = await ctx.request.validateUsing(identityValidator)
    const explicit = login?.replace === true
    if (
      (payload.expectedVersion > 0 || login) &&
      this.needsConfirmation(ctx, '/chats', { explicit })
    )
      return

    if (login) {
      if (user.hasPassword && !login.replace) {
        return ctx.response.conflict({ error: 'You already have a password' })
      }
      // The new password must also unlock the keys it was created for.
      if (!payload.unlockMethods.some((m) => m.kind === 'password')) {
        return ctx.response.unprocessableEntity({ error: 'The password must unlock your keys' })
      }
      if (
        !(await PasswordAuthService.checkNewKey(
          ctx.session,
          user.passwordId,
          login.newKey,
          login.proof
        ))
      ) {
        return ctx.response.unprocessableEntity({ error: 'That took too long. Try again.' })
      }
    }

    return this.handle(ctx, async () => {
      await E2eeService.setIdentity(user, payload)
      if (login) {
        // A replaced password signs in nowhere anymore, and unlocks nothing:
        // setIdentity just removed every unlock method it wrapped.
        PasswordAuthService.setKey(user, login.newKey)
        await user.save()
        // Like any password change: other sessions are signed out.
        await SessionVersionService.bump(ctx, user)
      }
      return E2eeService.identityState(user)
    })
  }

  /**
   * Adds a passkey. Harmless without the master key, so no confirmation;
   * recovery keys and passwords can't be added here (see E2eeService.addPasskey).
   */
  async addUnlockMethod(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const { method } = await ctx.request.validateUsing(unlockMethodValidator)
    return this.handle(ctx, async () => {
      const created = await E2eeService.addPasskey(user, method)
      return ctx.response.created(E2eeService.serializeUnlockMethod(created))
    })
  }

  /**
   * Replaces the recovery key (Settings → Security). The browser unwrapped
   * the master key with something the user has and wrapped it with a new
   * recovery key; the old one stops working.
   */
  async replaceRecoveryKey(ctx: HttpContext) {
    if (this.needsConfirmation(ctx, '/settings/security/recovery-key')) return
    const { method } = await ctx.request.validateUsing(unlockMethodValidator)
    return this.handle(ctx, async () => {
      const user = ctx.auth.getUserOrFail()
      await E2eeService.replaceRecoveryKey(user, method)
      return E2eeService.identityState(user)
    })
  }

  async deleteUnlockMethod(ctx: HttpContext) {
    if (this.needsConfirmation(ctx)) return
    return this.handle(ctx, async () => {
      await E2eeService.deleteUnlockMethod(ctx.auth.getUserOrFail(), Number(ctx.params.id))
      return { ok: true }
    })
  }

  async devices(ctx: HttpContext) {
    const devices = await E2eeService.listDevices(ctx.auth.getUserOrFail())
    const current = ctx.request.header(DEVICE_HEADER)
    return {
      devices: devices.map((d) => ({
        deviceId: d.publicId,
        name: d.name,
        createdAt: d.createdAt.toISO(),
        lastSeenAt: d.lastSeenAt?.toISO() ?? null,
        current: d.publicId === current,
      })),
    }
  }

  async registerDevice(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const { name, registration } = await ctx.request.validateUsing(deviceValidator)
    return this.handle(ctx, async () => {
      // Only this browser learns the token; it proves it's this device later.
      const { token, hash } = E2eeService.newRevokeToken()
      const device = await E2eeService.registerDevice(user, registration, name, hash)
      return ctx.response.created({
        deviceId: device.publicId,
        epoch: device.epoch,
        revokeToken: token,
      })
    })
  }

  private async device(ctx: HttpContext) {
    const device = await E2eeService.currentDevice(
      ctx.auth.getUserOrFail(),
      ctx.request.header(DEVICE_HEADER)
    )
    if (!device)
      ctx.response.status(428).send({ error: 'This browser needs to unlock encryption first' })
    return device
  }

  /** Whether this browser is still registered. */
  async currentDevice(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return
    return { deviceId: device.publicId }
  }

  async renewKeys(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return
    const { upload } = await ctx.request.validateUsing(prekeysValidator)
    return this.handle(ctx, async () => {
      await E2eeService.renewKeys(ctx.auth.getUserOrFail(), device, upload)
      return { epoch: device.epoch }
    })
  }

  /**
   * Revoking this browser (on sign-out) is always allowed; others need
   * confirmation. "This browser" means it sent the secret it got when it
   * registered: the device id alone is listed for any session to see.
   */
  async revokeDevice(ctx: HttpContext) {
    const user = ctx.auth.getUserOrFail()
    const deviceId = String(ctx.params.deviceId)
    const isCurrent =
      deviceId === ctx.request.header(DEVICE_HEADER) &&
      (await E2eeService.isDeviceToken(user, deviceId, ctx.request.header(DEVICE_TOKEN_HEADER)))
    if (!isCurrent && this.needsConfirmation(ctx)) return
    const revoked = await E2eeService.revokeDevice(user, deviceId)
    return revoked ? { ok: true } : ctx.response.notFound({ error: 'Not found' })
  }
}
