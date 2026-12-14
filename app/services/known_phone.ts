import type { HttpContext } from '@adonisjs/core/http'

const COOKIE = 'known_phone'

/**
 * Remembers, in an encrypted cookie on the device, the number of the last
 * account that signed in there. Asking for a code proves nothing, so anyone
 * can use up the texts strangers may send to a number; known devices have
 * their own, so its owner isn't locked out. Nothing is kept on the server.
 *
 * It stays after signing out, which is when it's needed. It never signs
 * anyone in. Besides limits, it lets a texted code alone sign in to an
 * account that also has a password or email (see AuthEntryController
 * .storeCode): this device has signed in with the number before.
 */
export default class KnownPhone {
  /** Only once the person has proven `phone`, or signed in to its account. */
  static remember(ctx: HttpContext, phone: string | null | undefined) {
    if (!phone) return
    ctx.response.encryptedCookie(COOKIE, phone, {
      httpOnly: true,
      sameSite: 'lax',
      maxAge: '400 days',
    })
  }

  static isKnown(ctx: HttpContext, phone: string) {
    return ctx.request.encryptedCookie(COOKIE) === phone
  }
}
