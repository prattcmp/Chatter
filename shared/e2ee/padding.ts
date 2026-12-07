/**
 * ISO/IEC 7816-4 style padding to 160-byte buckets (as Signal does), so
 * ciphertext length only reveals a coarse size class, not the exact length.
 */
export const PAD_BLOCK = 160

export function pad(plaintext: Uint8Array): Uint8Array<ArrayBuffer> {
  const length = Math.ceil((plaintext.length + 1) / PAD_BLOCK) * PAD_BLOCK
  const out = new Uint8Array(length)
  out.set(plaintext)
  out[plaintext.length] = 0x80
  return out
}

export function unpad(padded: Uint8Array): Uint8Array<ArrayBuffer> {
  if (padded.length === 0 || padded.length % PAD_BLOCK !== 0) throw new Error('Invalid padding')
  let end = padded.length - 1
  while (end >= 0 && padded[end] === 0) end--
  if (end < 0 || padded[end] !== 0x80) throw new Error('Invalid padding')
  return padded.slice(0, end)
}
