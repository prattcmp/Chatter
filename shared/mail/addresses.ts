/**
 * Email addresses as the app shows and takes them: "Ada Lovelace <ada@example.com>",
 * or just "ada@example.com", separated by commas or semicolons.
 */
export type Address = { name: string; address: string }

/**
 * Deliberately plain: one @, no spaces, a dot in the domain. Mail servers
 * check the rest, and a stricter pattern only refuses real addresses.
 */
const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]+$/

export function isAddress(value: string) {
  return value.length <= 254 && ADDRESS.test(value)
}

/** Splits on commas and semicolons that aren't inside quotes or angle brackets. */
function split(list: string) {
  const parts: string[] = []
  let current = ''
  let quoted = false
  let angled = false
  for (const char of list) {
    if (char === '"') quoted = !quoted
    else if (char === '<' && !quoted) angled = true
    else if (char === '>' && !quoted) angled = false
    if ((char === ',' || char === ';') && !quoted && !angled) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

/**
 * Reads a list someone typed. Returns the addresses it could read and the
 * parts it couldn't, so a form can point at the bad one.
 */
export function parseAddressList(list: string): { addresses: Address[]; invalid: string[] } {
  const addresses: Address[] = []
  const invalid: string[] = []
  for (const part of split(list ?? '')) {
    const angled = part.match(/^(.*)<([^<>]+)>$/)
    const name = angled
      ? angled[1]
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .trim()
      : ''
    const address = (angled ? angled[2] : part).trim().toLowerCase()
    if (isAddress(address)) addresses.push({ name, address })
    else invalid.push(part)
  }
  return { addresses, invalid }
}

/** One address as a header would have it: `"Name" <address>`, or the bare address. */
export function formatAddress({ name, address }: Address) {
  if (!name) return address
  const safe = name.replace(/["\\\r\n]/g, '')
  return `"${safe}" <${address}>`
}

/** A list for an editable field: `Name <address>, …`. */
export function formatAddressList(list: Address[]) {
  return list.map(({ name, address }) => (name ? `${name} <${address}>` : address)).join(', ')
}

/** What to call someone in a list: their name, or the address. */
export function displayName(address: Address | null | undefined) {
  if (!address) return ''
  return address.name || address.address
}
