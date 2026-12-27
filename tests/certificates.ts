/**
 * TLS certificates made on the spot, to see that only a good one is taken
 * (tests/functional/email/website_tunnel.spec.ts): signed by whom, for which
 * name, and good from when to when are all up to the test.
 */
import { type KeyObject, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

const der = (tag: number, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts)
  const size = body.length
  const length = size < 0x80 ? [size] : size < 0x100 ? [0x81, size] : [0x82, size >> 8, size & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}
const seq = (...parts: Uint8Array[]) => der(0x30, ...parts)
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'))
const ECDSA_SHA256 = seq(oid('2a8648ce3d040302'))
const nameOf = (text: string) => seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from(text)))))
const time = (at: Date) => der(0x18, Buffer.from(at.toISOString().replace(/[-:T]|\.\d+/g, '')))

/** A server's name, or its address. */
const altName = (host: string) =>
  /^[\d.]+$/.test(host)
    ? der(0x87, Buffer.from(host.split('.').map(Number)))
    : der(0x82, Buffer.from(host))

export type Signer = { name: string; key: KeyObject }
export type Certificate = Signer & { der: Buffer; key: KeyObject; cert: string; keyPem: string }

export const pem = (whole: Buffer) =>
  [
    '-----BEGIN CERTIFICATE-----',
    ...whole.toString('base64').match(/.{1,64}/g)!,
    '-----END CERTIFICATE-----',
    '',
  ].join('\n')

const DAY = 86_400_000

export function certificate(options: {
  name: string
  /** The one that signs it. None: it signs itself. */
  by?: Signer
  /** The server names it's for. None: it's an authority. */
  hosts?: string[]
  /** Days from now. */
  from?: number
  to?: number
}): Certificate {
  const { name, by, hosts, from = -10, to = 300 } = options
  const { privateKey: key, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const now = Date.now()
  const extension = (id: string, value: Buffer, critical = false) =>
    seq(oid(id), ...(critical ? [Buffer.from('0101ff', 'hex')] : []), der(0x04, value))
  const extensions = hosts
    ? [extension('551d11', seq(...hosts.map(altName)))]
    : [
        extension('551d13', seq(Buffer.from('0101ff', 'hex')), true),
        extension('551d0f', Buffer.from('03020204', 'hex'), true),
      ]
  const body = seq(
    der(0xa0, Buffer.from('020102', 'hex')),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    ECDSA_SHA256,
    nameOf(by?.name ?? name),
    seq(time(new Date(now + from * DAY)), time(new Date(now + to * DAY))),
    nameOf(name),
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(...extensions))
  )
  const signature = sign('sha256', body, by?.key ?? key)
  const whole = seq(body, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature))
  return {
    name,
    key,
    der: whole,
    cert: pem(whole),
    keyPem: key.export({ type: 'pkcs8', format: 'pem' }).toString(),
  }
}
