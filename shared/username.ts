/**
 * Usernames, the same in the browser and on the server. Optional, set in
 * Settings → Messages, and only ever a way for people to start a chat with
 * you: never a way to sign in.
 *
 * Stored and compared in lowercase, so `Ada` and `ada` are one name and the
 * database's unique index keeps each one to one account. Only a to z, 0 to 9
 * and underscores, starting with a letter: no look-alike letters from other
 * alphabets, nothing that could be read as a phone number, and no dots, so
 * a username can't be mistaken for an email.
 *
 * Wherever an email or phone number can be typed to reach someone, a
 * username is typed with an @ in front (`@ada`). That keeps the three kinds
 * apart: an email has something before its @, and a number starts with a
 * digit or a +.
 */

export const USERNAME_MIN = 3
export const USERNAME_MAX = 24

const PATTERN = /^[a-z][a-z0-9_]*$/

/**
 * Names nobody can take, because people could take them for Chatter itself
 * or for everyone in a chat.
 */
const RESERVED = new Set([
  'abuse',
  'admin',
  'administrator',
  'all',
  'chatter',
  'everyone',
  'help',
  'here',
  'info',
  'mod',
  'moderator',
  'noreply',
  'official',
  'postmaster',
  'root',
  'security',
  'staff',
  'support',
  'system',
  'team',
  'tochatter',
  'webmaster',
])

/** As typed, with or without the @: lowercase, trimmed and without it. */
function clean(input: string) {
  return input.trim().replace(/^@/, '').toLowerCase()
}

/**
 * Why `input` can't be a username, in words for the person typing it, or
 * null if it can. Taken names are only found out by trying to save one.
 */
export function usernameProblem(input: string): string | null {
  const name = clean(input)
  if (name.length < USERNAME_MIN) return `Use at least ${USERNAME_MIN} characters.`
  if (name.length > USERNAME_MAX) return `Use at most ${USERNAME_MAX} characters.`
  if (!/^[a-z]/.test(name)) return 'Start with a letter.'
  if (!PATTERN.test(name)) return 'Use only letters, numbers and underscores.'
  if (RESERVED.has(name)) return "That username can't be used."
  return null
}

/** `Ada`, ` @ada ` → `ada`; null if it can't be a username. */
export function normalizeUsername(input: string): string | null {
  return usernameProblem(input) ? null : clean(input)
}

/** Whether a typed or stored address is meant as a username (`@ada`). */
export function isUsernameAddress(address: string) {
  return address.trim().startsWith('@')
}

/**
 * `@ada` as an address (how chats and allowlists keep it), or null if it
 * isn't one. The @ is required here: `ada` alone could be anything.
 */
export function usernameAddress(input: string): string | null {
  if (!isUsernameAddress(input)) return null
  const name = normalizeUsername(input)
  return name && `@${name}`
}
