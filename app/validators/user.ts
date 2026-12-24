import vine from '@vinejs/vine'
import { hybridSig, loginKey, unlockMethod } from '#validators/e2ee'

/**
 * Shared rules for email and login keys. Passwords never reach the server:
 * the browser sends a signature, or a new public key with proof that it
 * holds the private half (see PasswordAuthService). Length and confirmation
 * rules for the password itself are enforced in the browser.
 */
const email = () => vine.string().trim().toLowerCase().email().maxLength(254)

/**
 * Sign-in: which account are we talking about?
 */
export const emailValidator = vine.create({
  email: email(),
})

/**
 * The name step on /start (first sign-in, or the default user).
 */
export const nameValidator = vine.create({
  fullName: vine.string().trim().minLength(1).maxLength(255),
})

/**
 * Password login. The email comes from the session (set by the sign-in step).
 */
export const loginValidator = vine.create({
  signature: hybridSig(),
})

/**
 * Setting or changing the password on the Security page. `currentSignature`
 * (over the 'change' nonce) is checked in the controller when the account
 * already has a password, unless `forgot` is set. `unlockMethod` is the account master key
 * re-wrapped for the new password, sent when this browser has keys unlocked.
 */
export const changePasswordValidator = vine.create({
  currentSignature: hybridSig().optional(),
  /** The user forgot the current password (see SecurityController.updatePassword). */
  forgot: vine.boolean().optional(),
  newKey: loginKey(),
  proof: hybridSig(),
  unlockMethod: unlockMethod().optional(),
})

/**
 * Confirming it's you before a security change: a password signature, or a
 * 2FA code. Which one is required depends on the account.
 */
export const confirmValidator = vine.create({
  signature: hybridSig().optional(),
  code: vine.string().trim().optional(),
})

/**
 * A 2FA code: 6 digits from the authenticator app, or a recovery code.
 */
export const twoFactorCodeValidator = vine.create({
  code: vine.string().trim().minLength(6).maxLength(32),
})

/**
 * Adding a phone number: the number as typed (PhoneService normalizes it),
 * then the code texted to it.
 */
export const phoneValidator = vine.create({
  phone: vine.string().trim().maxLength(32),
})

export const phoneCodeValidator = vine.create({
  code: vine.string().trim().maxLength(12),
})

/**
 * Setting up text-message 2FA: the number, and whether people may also
 * message you at it (the checkbox, on by default).
 */
export const smsTwoFactorValidator = vine.create({
  phone: vine.string().trim().maxLength(32),
  shareForMessaging: vine.boolean().optional(),
})

/** Turning text-message 2FA off (its own field, beside the app's form). */
export const smsTwoFactorOffValidator = vine.create({
  smsCode: vine.string().trim().minLength(6).maxLength(32),
})

/** Settings → Messages: who can send you chat requests. */
export const messageRequestsValidator = vine.create({
  messageRequests: vine.enum(['open', 'ask', 'block'] as const),
})

/**
 * Settings → Messages: a username as typed. Its rules are checked in
 * UsernameService, which says what's wrong in words (shared/username.ts).
 */
export const usernameValidator = vine.create({
  username: vine.string().trim().maxLength(64),
})
