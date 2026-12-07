/** Small pieces of state and types shared by the chat layout and page. */
import { ref, shallowRef } from 'vue'
import type { CountryCode } from 'libphonenumber-js/min'
import type { ChatClient, Recipient } from '@shared/chat/client'

export type ChatPageProps = {
  chatEnabled: boolean
  /** Whose country code a phone number typed without one gets. */
  phoneCountry: CountryCode
}

/**
 * One chip in the recipients bar, known by an address you typed, a contact
 * card, or only as a member of the open chat. The label is never used to
 * find someone: people choose their own names.
 */
export type Chip = { kind: 'address' | 'card' | 'member'; token: string; label: string }

export type Person = ReturnType<ChatClient['people']>[number]

/** Desktop sidebar hidden (the page header then leaves room for the toggle). */
export const sidebarCollapsed = ref(false)

/** Carried from an open chat to a new draft. */
export const pendingDraft = shallowRef<{ chips: Chip[]; chooseName: boolean } | null>(null)

/* -------------------------------- Open chat ------------------------------- */

/**
 * Which chat is open, kept after the # in the URL. Browsers never send that
 * part, so the server doesn't learn which chat you're looking at.
 */
const fromHash = () => {
  const id = window.location.hash.slice(1)
  return /^[A-Za-z0-9_-]{22}$/.test(id) ? id : null
}

export const openChatId = ref(fromHash())
window.addEventListener('hashchange', () => (openChatId.value = fromHash()))
/** The page can also be left and come back to without a hashchange. */
export const syncOpenChat = () => (openChatId.value = fromHash())

export function showChat(chatId: string | null) {
  if (chatId) window.location.hash = chatId
  else window.history.pushState(window.history.state, '', '/chats')
  syncOpenChat()
}

/* --------------------------------- People --------------------------------- */

export function chipFor(person: Person): Chip {
  const label = person.name
  if (person.card) return { kind: 'card', token: person.card, label }
  if (person.invited?.address) return { kind: 'address', token: person.invited.address, label }
  if (person.invited?.card) return { kind: 'card', token: person.invited.card, label }
  return { kind: 'member', token: person.memberId, label }
}

export function recipientOf({ kind, token, label }: Chip): Recipient {
  return kind === 'card' ? { card: token, label } : { address: token, label }
}

export const titleOf = (people: Person[]) => people.map((p) => p.name).join(', ')

export function initialsOf(name: string) {
  if (/^[+\d]/.test(name)) return '#'
  const [first, last] = name.split(/[\s@]+/)
  const letters =
    last && !name.includes('@') ? [...first][0] + [...last][0] : [...first].slice(0, 2).join('')
  return (letters || '?').toUpperCase()
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
