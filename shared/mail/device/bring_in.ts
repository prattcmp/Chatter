/** For a message a device brings in, whichever way it got it. */
import { MAX_FILE, type CourierRule } from '../courier.js'
import { ruleMatches } from '../rules.js'
import type { ReadMessage } from './read_message.js'
import { ruleSubject } from './seal_message.js'

/**
 * The person's rules that a message matches, in order, and those that wait:
 * their question for the local AI is asked later, by the desktop app.
 */
export async function rulesFor(all: CourierRule[], message: ReadMessage, accountId: number) {
  const rules: number[] = []
  const waiting: number[] = []
  if (!all.length) return { rules, waiting }
  const subject = ruleSubject(message, accountId)
  for (const rule of all) {
    let asks = false
    const later = async () => {
      asks = true
      return false
    }
    const matches = await ruleMatches(rule, subject, later)
    if (matches) rules.push(rule.id)
    else if (asks) waiting.push(rule.id)
    if (matches && rule.stopProcessing) break
  }
  return { rules, waiting }
}

/** What was left on the mail server, said at the end of the text. */
export function noteOn(files: { filename: string | null; size: number }[], large: boolean) {
  if (large) {
    return '\n\n[This message is over 40 MB. Chatter brought in only its beginning, without its files.]'
  }
  const left = files.filter((file) => file.size > MAX_FILE)
  if (!left.length) return ''
  const names = left.map((file) => file.filename ?? 'unnamed').join(', ')
  return `\n\n[Chatter left out ${left.length === 1 ? 'a file' : `${left.length} files`} over 25 MB: ${names}]`
}
