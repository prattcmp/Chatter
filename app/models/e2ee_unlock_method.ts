import { E2EeUnlockMethodSchema } from '#database/schema'

export type UnlockKind = 'passkey' | 'recovery' | 'passphrase' | 'password'

/** One way to unwrap a user's AMK. Useless without the matching secret. */
export default class E2eeUnlockMethod extends E2EeUnlockMethodSchema {
  static table = 'e2ee_unlock_methods'
  declare kind: UnlockKind
}
