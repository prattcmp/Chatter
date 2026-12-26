/**
 * New-mail notifications on this device: a system notification for each
 * message that arrives in a mailbox's Inbox while Chatter is open. Off until
 * you turn it on in Settings, which asks the system for permission. Each
 * mailbox can be kept quiet too (Settings → Email → Accounts, for every
 * device), whether it's in the unified Inbox or not.
 */
import { ref } from 'vue'
import { displayName } from '@shared/mail/addresses'
import { NewMail } from '@shared/mail/new_mail'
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

const newMail = new NewMail<MessageSummary>()

/** Starts over: what's there now doesn't notify, only what comes after. */
export const forgetSeen = () => newMail.forget()

/**
 * Called with the newest Inbox mail of every mailbox that notifies, whenever
 * mail loads. The first call only notes where things stand.
 */
export function noticeNew(messages: MessageSummary[], open: (message: MessageSummary) => void) {
  const fresh = newMail.look(messages)
  if (!notificationsOn.value || !fresh.length) return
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
