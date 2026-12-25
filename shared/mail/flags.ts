/**
 * Flag colors, as Apple Mail has them (Outlook and Thunderbird have
 * similar colored flags and tags). A flagged message is "\Flagged" on its
 * IMAP server, and its color is kept in the keywords Apple Mail uses
 * ($MailFlagBit0–2), so other apps that know them show the same color.
 * Labels use the same colors.
 */
export const FLAG_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const
export type FlagColor = (typeof FLAG_COLORS)[number]

export const FLAG_NAMES: Record<FlagColor, string> = {
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
  gray: 'Gray',
}

/** How each color looks (readable on light and dark backgrounds). */
export const FLAG_HEX: Record<FlagColor, string> = {
  red: '#e5484d',
  orange: '#f76b15',
  yellow: '#e2a336',
  green: '#30a46c',
  blue: '#3e63dd',
  purple: '#8e4ec6',
  gray: '#8b8d98',
}

export function isFlagColor(value: unknown): value is FlagColor {
  return typeof value === 'string' && (FLAG_COLORS as readonly string[]).includes(value)
}

/** Apple Mail's keywords: the color's number (red 0 … gray 6) in three bits. */
export const FLAG_BIT_KEYWORDS = ['$MailFlagBit0', '$MailFlagBit1', '$MailFlagBit2'] as const

export function flagKeywords(color: FlagColor) {
  const index = FLAG_COLORS.indexOf(color)
  return FLAG_BIT_KEYWORDS.filter((_keyword, bit) => index & (1 << bit))
}

/** The color a server's keywords say, or null when it has none of them. */
export function colorFromKeywords(flags: Iterable<string>) {
  const set = new Set([...flags].map((flag) => flag.toLowerCase()))
  if (!FLAG_BIT_KEYWORDS.some((keyword) => set.has(keyword.toLowerCase()))) return null
  const index = FLAG_BIT_KEYWORDS.reduce(
    (sum, keyword, bit) => (set.has(keyword.toLowerCase()) ? sum | (1 << bit) : sum),
    0
  )
  return FLAG_COLORS[index] ?? 'red'
}
