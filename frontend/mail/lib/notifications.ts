/**
 * New-mail alerts on this device: a system notification for each message
 * that arrives in the Inbox while Chatter is open. Off until
 * you turn it on in Settings, which asks the system for permission.
 */
import { ref } from 'vue'
import { displayName } from '@shared/mail/addresses'
import type { MessageSummary } from '~/mail/lib/mail'
import { platform } from '~/mail/lib/platform'

const KEY = 'chatter.mail.notifications'

export function notificationsSupported() {
  // Phone web views don't offer this API.
  return platform !== 'phone' && typeof Notification !== 'undefined'
}

function saved() {
  try {
    return (
      localStorage.getItem(KEY) === '1' &&
      notificationsSupported() &&
      Notification.permission === 'granted'
    )
  } catch {
    return false
  }
}

export const notificationsOn = ref(saved())

export async function setNotifications(on: boolean) {
  if (on && Notification.permission !== 'granted') {
    const answer = await Notification.requestPermission()
    on = answer === 'granted'
  }
  notificationsOn.value = on
  try {
    localStorage.setItem(KEY, on ? '1' : '0')
  } catch {
    // Not remembered; fine for this visit.
  }
}

/**
 * The newest Inbox message already seen, by its date, so only newer ones
 * notify. By date, not id: older mail brought in from a mailbox's history
 * gets new ids, and mustn't announce itself as new.
 */
let newestSeen = 0

/**
 * Called with the Inbox's first page each time it loads. The first call only
 * notes where things stand.
 */
export function noticeInbox(messages: MessageSummary[], open: (message: MessageSummary) => void) {
  const when = (m: MessageSummary) => Date.parse(m.date) || 0
  const newest = messages.reduce((max, m) => Math.max(max, when(m)), 0)
  const first = newestSeen === 0
  const fresh = messages.filter((m) => when(m) > newestSeen && !m.isRead)
  newestSeen = Math.max(newestSeen, newest)
  if (first || !notificationsOn.value || !fresh.length) return
  if (document.visibilityState === 'visible' && document.hasFocus()) return

  const show = fresh.slice(0, 3)
  for (const message of show) {
    const note = new Notification(displayName(message.from) || 'New mail', {
      body: message.subject || '(No subject)',
      tag: `chatter-mail-${message.id}`,
    })
    note.addEventListener('click', () => {
      window.focus()
      open(message)
      note.close()
    })
  }
  if (fresh.length > show.length) {
    new Notification('Email', { body: `${fresh.length - show.length} more new messages` })
  }
}
