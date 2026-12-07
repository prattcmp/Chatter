import { isIPv6 } from 'node:net'

/**
 * The network to count a visitor's limits by. IPv4: the address, also when
 * written as IPv6 (::ffff:1.2.3.4). IPv6: its /64, since one connection has
 * endless addresses in there.
 */
export function networkOf(ip: string) {
  const address = ip.split('%')[0]
  if (!isIPv6(address)) return address
  // The URL parser writes every IPv6 address the same way: hex groups, "::" for zeros.
  const [head, tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::')
  const start = head ? head.split(':') : []
  const end = tail ? tail.split(':') : []
  const groups = [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end]
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    return groups
      .slice(6)
      .map((group) => Number.parseInt(group, 16))
      .flatMap((pair) => [pair >> 8, pair & 255])
      .join('.')
  }
  return `${groups.slice(0, 4).join(':')}::/64`
}
