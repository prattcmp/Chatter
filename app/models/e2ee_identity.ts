import { E2EeIdentitySchema } from '#database/schema'
import type { PublicIdentity } from '#shared/e2ee/keys'

/** A user's public identity keys plus their AMK-wrapped private halves. */
export default class E2eeIdentity extends E2EeIdentitySchema {
  static table = 'e2ee_identities'
  static selfAssignPrimaryKey = true

  get publicIdentity(): PublicIdentity {
    return {
      sig: this.ikSigPub,
      dh: this.ikDhPub,
      pq: this.ikPqPub,
      binding: JSON.parse(this.binding),
    }
  }
}
