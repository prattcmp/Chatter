import { E2EeDeviceSchema } from '#database/schema'

/** One browser's public keys, all signed by the owner's identity key. */
export default class E2eeDevice extends E2EeDeviceSchema {
  static table = 'e2ee_devices'
}
