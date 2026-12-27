/**
 * Messages of one conversation share a key: the first Message-ID in its
 * References (the thread's start), else the one it replies to, else its own.
 */
export function threadKeyFor(
  messageId: string | null,
  inReplyTo: string | null,
  references: string | null
) {
  const first = references?.trim().split(/\s+/)[0]
  return (first || inReplyTo || messageId || null)?.slice(0, 998) ?? null
}
