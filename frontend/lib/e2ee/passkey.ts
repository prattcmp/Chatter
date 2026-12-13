/**
 * Passkeys as an unlock method, via the WebAuthn PRF extension.
 *
 * The authenticator computes HMAC(credential secret, salt) and hands us 32
 * bytes. The output is bound to this site (a phishing site gets different
 * bytes), the server never sees it, and it syncs with the passkey (iCloud
 * Keychain, Google Password Manager, 1Password, ...). We use it as key
 * material to wrap the account master key: no password to remember.
 *
 * This is not used to sign in, only to unlock encryption keys, so the
 * challenge doesn't need to come from (or be checked by) the server.
 *
 * Not every passkey provider supports PRF. Passkeys stored in some password
 * managers (Bitwarden, for one) sign in fine but return no PRF output, so
 * they can't protect keys; we say so and offer the password instead.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { fromB64, randomBytes, toB64 } from '@shared/e2ee/bytes'
import { bundled } from '~/lib/http'

/**
 * The iOS app's bundled page runs on capacitor://localhost, where WebKit
 * won't use passkeys for the server's domain. Its own plugin
 * (mobile/ios/App/App/CapacitorView.swift) does the same with the server's
 * domain as relying party, so the passkeys and their PRF output match the
 * website's. It speaks standard base64.
 */
type NativeResult = {
  credentialId?: string
  output?: string | null
  supported?: boolean
  cancelled?: boolean
}
const NativePasskey = registerPlugin<{
  create(options: {
    name: string
    displayName: string
    userId: string
    salt: string
  }): Promise<NativeResult>
  evaluate(options: { passkeys: { credentialId: string; salt: string }[] }): Promise<NativeResult>
}>('Passkey')
/** Only the bundled app: older builds load the website, where WebAuthn works as in Safari. */
const native = () => bundled && Capacitor.isPluginAvailable('Passkey')

const toStandard = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromStandard = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

/** What a browser throws when the person dismisses the sheet. */
const cancelled = () => new DOMException('The passkey request was cancelled.', 'NotAllowedError')

export class PrfUnsupportedError extends Error {
  constructor() {
    super(
      "This passkey can't unlock encryption keys. Some password managers, like Bitwarden, " +
        "don't support that yet. Save the passkey to this device or phone instead, or use a password."
    )
  }
}

/**
 * Asks the passkey provider to delete a passkey we just created but can't
 * use (WebAuthn Signal API, where supported). Best effort.
 */
async function forgetPasskey(rawId: ArrayBuffer) {
  const signal = (
    PublicKeyCredential as unknown as {
      signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>
    }
  ).signalUnknownCredential
  if (!signal) return
  const credentialId = toB64(new Uint8Array(rawId))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
  try {
    await signal.call(PublicKeyCredential, { rpId: location.hostname, credentialId })
  } catch {
    // Unsupported or refused: the passkey just stays unused.
  }
}

export function passkeysAvailable() {
  if (bundled) return native()
  return typeof window !== 'undefined' && 'PublicKeyCredential' in window && !!navigator.credentials
}

type PrfResults = { results?: { first?: ArrayBuffer }; enabled?: boolean }

function prfOutput(credential: PublicKeyCredential) {
  const prf = (credential.getClientExtensionResults() as { prf?: PrfResults }).prf
  const first = prf?.results?.first
  return first ? new Uint8Array(first) : null
}

/**
 * Creates a passkey for Chatter encryption and returns its id, the PRF salt
 * and the PRF output. Some browsers only evaluate PRF on `get`, so we do a
 * follow-up assertion when `create` reports PRF support without an output.
 * A provider that doesn't report support fails here, with one prompt, not
 * after a second one.
 */
/** `account` is how the account is named in the passkey list (its email or number). */
export async function createPasskey(user: { id: number; account: string; name: string }) {
  if (!passkeysAvailable()) throw new PrfUnsupportedError()
  const salt = randomBytes(32)

  if (native()) {
    const created = await NativePasskey.create({
      name: user.account,
      displayName: `${user.name} (Chatter encryption)`,
      userId: toStandard(randomBytes(16)),
      salt: toStandard(salt),
    })
    if (created.cancelled || !created.credentialId) throw cancelled()
    if (!created.supported && !created.output) throw new PrfUnsupportedError()
    const credentialId = toB64(fromStandard(created.credentialId))
    if (created.output) {
      return { credentialId, salt: toB64(salt), output: fromStandard(created.output) }
    }
    // Some providers only evaluate PRF when the passkey is used.
    const evaluated = await evaluatePasskeys([{ credentialId, salt: toB64(salt) }])
    return { credentialId, salt: toB64(salt), output: evaluated.output }
  }

  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Chatter encryption' },
      user: {
        id: randomBytes(16),
        name: user.account,
        displayName: `${user.name} (Chatter encryption)`,
      },
      challenge: randomBytes(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -8 }, // Ed25519
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null
  if (!credential) throw new PrfUnsupportedError()

  const prf = (credential.getClientExtensionResults() as { prf?: PrfResults }).prf
  let output = prfOutput(credential)
  if (!output && prf?.enabled !== true) {
    await forgetPasskey(credential.rawId)
    throw new PrfUnsupportedError()
  }

  const credentialId = toB64(new Uint8Array(credential.rawId))
  if (!output) {
    const evaluated = await evaluatePasskeys([{ credentialId, salt: toB64(salt) }])
    output = evaluated.output
  }
  return { credentialId, salt: toB64(salt), output }
}

/**
 * Asks for any of the given passkeys and returns which one was used and its
 * PRF output for that passkey's salt.
 */
export async function evaluatePasskeys(passkeys: { credentialId: string; salt: string }[]) {
  if (!passkeysAvailable() || !passkeys.length) throw new PrfUnsupportedError()

  if (native()) {
    const used = await NativePasskey.evaluate({
      passkeys: passkeys.map((p) => ({
        credentialId: toStandard(fromB64(p.credentialId)),
        salt: toStandard(fromB64(p.salt)),
      })),
    })
    if (used.cancelled || !used.credentialId) throw cancelled()
    if (!used.output) throw new PrfUnsupportedError()
    return {
      credentialId: toB64(fromStandard(used.credentialId)),
      output: fromStandard(used.output),
    }
  }

  const evalByCredential: Record<string, { first: Uint8Array }> = {}
  for (const passkey of passkeys)
    evalByCredential[passkey.credentialId] = { first: fromB64(passkey.salt) }

  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: randomBytes(32),
      allowCredentials: passkeys.map((p) => ({ type: 'public-key', id: fromB64(p.credentialId) })),
      userVerification: 'required',
      extensions: { prf: { evalByCredential } } as AuthenticationExtensionsClientInputs,
      timeout: 120_000,
    },
  })) as PublicKeyCredential | null
  if (!credential) throw new PrfUnsupportedError()

  const output = prfOutput(credential)
  if (!output) throw new PrfUnsupportedError()
  return { credentialId: toB64(new Uint8Array(credential.rawId)), output }
}
