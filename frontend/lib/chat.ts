/** Small pieces of state and types shared by the chat layout and page. */
import { ref, shallowRef } from 'vue'
import { router } from '~/router'
import type { CountryCode } from 'libphonenumber-js/min'
import type { ChatClient, Recipient } from '@shared/chat/client'
import type { Photo, Retention } from '@shared/chat/protocol'
import type { VideoFile } from '~/lib/videos'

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

/** What a message box holds: text, and a photo or a video (a share is one of these). */
export type ComposerContents = { text: string; image: File | null; video?: VideoFile | null }

/**
 * Shared from another app, or left in the box of the chat being left, and
 * given a chat (`chatId`, null for a new one): that chat's composer puts it
 * in its box. Only that one takes it. The composer on screen when the chat
 * is picked is about to be replaced, and would take it away with it.
 */
export const shareDraft = shallowRef<{ chatId: string | null; contents: ComposerContents } | null>(
  null
)

/** Puts `contents` in the box of `chatId` (null: a new chat) once that chat is open. */
export function handOver(chatId: string | null, contents: ComposerContents) {
  shareDraft.value = { chatId, contents }
}

/* -------------------------------- Open chat ------------------------------- */

/**
 * Which chat is open, kept after the # in the URL. Browsers never send that
 * part, so the server doesn't learn which chat you're looking at.
 */
const chatIdIn = (hash: string) => {
  const id = hash.slice(1)
  return /^[A-Za-z0-9_-]{22}$/.test(id) ? id : null
}
const fromHash = () => chatIdIn(window.location.hash)

export const openChatId = ref(fromHash())
export const syncOpenChat = () => (openChatId.value = fromHash())
// Every move (a chat, back and forward, another page and back) goes through the router.
router.afterEach((to) => (openChatId.value = chatIdIn(to.hash)))

export function showChat(chatId: string | null) {
  void router.push({ path: '/chats', hash: chatId ? `#${chatId}` : '' })
}

/* -------------------------- Disappearing messages ------------------------- */

const UNITS = [
  { seconds: 365 * 86400, name: 'year', short: 'y', beside: 'yr' },
  { seconds: 30 * 86400, name: 'month', short: 'mo', beside: 'mo' },
  { seconds: 86400, name: 'day', short: 'd', beside: 'day' },
  { seconds: 3600, name: 'hour', short: 'h', beside: 'hr' },
  { seconds: 60, name: 'minute', short: 'm', beside: 'min' },
]

function inUnits(seconds: number) {
  // A day reads as "24 hours", next to 6 and 12.
  if (seconds === 86400) return { count: 24, unit: UNITS[3] }
  // Someone else's app can pick a time we don't offer: that one is rounded.
  const unit =
    UNITS.find((u) => seconds % u.seconds === 0) ??
    UNITS.find((u) => seconds > u.seconds) ??
    UNITS[4]
  return { count: Math.max(1, Math.round(seconds / unit.seconds)), unit }
}

/** "6 hours", or "Off". */
export function retentionLabel(retention: Retention) {
  if (!retention) return 'Off'
  const { count, unit } = inUnits(retention)
  return `${count} ${unit.name}${count === 1 ? '' : 's'}`
}

/** "6h", for small buttons. */
export function shortRetention(retention: number) {
  const { count, unit } = inUnits(retention)
  return `${count}${unit.short}`
}

/** "6 hr", beside the clock on a message. */
export function messageRetention(retention: number) {
  const { count, unit } = inUnits(retention)
  return `${count} ${unit.beside}${unit.name === 'day' && count > 1 ? 's' : ''}`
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

/** Who's still in a chat: in a group, not those who left or were removed. */
export const present = (people: Person[]) => people.filter((p) => !p.gone)

/** A chat's title: a group's own name, or the people still in it. */
export function chatTitle(people: Person[], groupName?: string | null) {
  const here = present(people)
  return groupName || titleOf(here.length ? here : people)
}

/** A chat's picture: a group's photo, or the other person's in a chat of two. */
export function chatPhoto(people: Person[], group: { photo: Photo | null } | null) {
  if (group) return group.photo
  return people.length === 1 ? people[0].avatar : null
}

export function initialsOf(label: string) {
  if (/^[+\d]/.test(label)) return '#'
  // A username's @ isn't part of it.
  const name = label.replace(/^@/, '')
  const [first, last] = name.split(/[\s@]+/)
  const letters =
    last && !name.includes('@') ? [...first][0] + [...last][0] : [...first].slice(0, 2).join('')
  return (letters || '?').toUpperCase()
}

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
