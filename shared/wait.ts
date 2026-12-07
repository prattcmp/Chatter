/** "45 seconds" / "1 minute" / "8 minutes" / "24 hours", rounded up, for rate-limit messages. */
export function formatWait(seconds: number) {
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`
  if (seconds < 60) return count(seconds, 'second')
  const minutes = Math.ceil(seconds / 60)
  return minutes < 60 ? count(minutes, 'minute') : count(Math.ceil(minutes / 60), 'hour')
}
