/** Colors a calendar or event can take: the brand first, then a balanced set. */
export const PALETTE = [
  { name: 'Iris', value: '#6a8cff' },
  { name: 'Violet', value: '#8b5cf6' },
  { name: 'Grape', value: '#3a1a86' },
  { name: 'Mint', value: '#3ecf8e' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Sky', value: '#38bdf8' },
  { name: 'Amber', value: '#f5a524' },
  { name: 'Coral', value: '#e0685c' },
  { name: 'Rose', value: '#f472b6' },
  { name: 'Slate', value: '#8d8ca5' },
]

export function colorName(value: string) {
  return PALETTE.find((c) => c.value === value.toLowerCase())?.name ?? value
}
