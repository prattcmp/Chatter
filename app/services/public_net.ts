import dns from 'node:dns'
import net, { type LookupFunction } from 'node:net'

/**
 * Connections the server makes to an address someone typed or sent: mail
 * servers, pictures in mail, subscribed calendars. They may only reach the
 * public internet, never this machine or its network, or an address could
 * make the server call a router's admin page or a cloud metadata service.
 */

/** The address is on a private, loopback, link-local or other special network. */
export class BlockedAddressError extends Error {
  code = 'E_BLOCKED_ADDRESS'

  constructor(host: string) {
    super(`${host} isn't on the public internet.`)
  }
}

const blocked = new net.BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4')
}
for (const [address, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(address, prefix, 'ipv6')
}

/** True for any IP address that isn't on the public internet (and for anything that isn't one). */
export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address)
  if (family === 4) return blocked.check(address, 'ipv4')
  if (family !== 6) return true
  const lower = address.toLowerCase()
  // IPv4 written as IPv6 (::ffff:10.0.0.1, ::ffff:a00:1).
  const mapped = lower.match(/^(?:0*:)*:?ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateAddress(mapped[1])
  const hex = lower.match(/^(?:0*:)*:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (hex) {
    const high = Number.parseInt(hex[1], 16)
    const low = Number.parseInt(hex[2], 16)
    return isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`)
  }
  return blocked.check(address, 'ipv6')
}

/**
 * A `lookup` for http and https requests that leaves out private addresses.
 * The check is on the address actually connected to, so a name can't pass
 * it and then switch to a private one.
 */
export function publicLookup(allowPrivate = false): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...options, all: true }, (error, found) => {
      if (error) return callback(error, '', 4)
      const addresses = found as dns.LookupAddress[]
      const usable = allowPrivate
        ? addresses
        : addresses.filter((entry) => !isPrivateAddress(entry.address))
      if (!usable.length) return callback(new BlockedAddressError(hostname), '', 4)
      if ((options as dns.LookupOptions).all) return callback(null, usable as never)
      callback(null, usable[0].address, usable[0].family)
    })
  }
}

/** A literal address in a URL skips the lookup, so it's checked before connecting. */
export function assertPublicHost(host: string, allowPrivate = false) {
  const bare = host.replace(/^\[|\]$/g, '')
  if (!allowPrivate && net.isIP(bare) && isPrivateAddress(bare)) throw new BlockedAddressError(bare)
}

/**
 * Where to connect for a server that isn't reached over http (mail): the
 * address `host` resolves to, checked, and the name its certificate has to
 * be for. Connecting to the address itself means it can't change in between.
 */
export async function resolvePublicHost(host: string, allowPrivate = false) {
  if (net.isIP(host)) {
    assertPublicHost(host, allowPrivate)
    return { address: host, servername: undefined }
  }
  const addresses = await dns.promises.lookup(host, { all: true })
  const usable = allowPrivate
    ? addresses
    : addresses.filter((entry) => !isPrivateAddress(entry.address))
  if (!usable.length) throw new BlockedAddressError(host)
  // IPv4 first: many servers have no IPv6 connection to the internet.
  const best = usable.find((entry) => entry.family === 4) ?? usable[0]
  return { address: best.address, servername: host }
}
