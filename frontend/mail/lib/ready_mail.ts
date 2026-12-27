/**
 * Mail the iPhone app fetched while it was closed, so the Email tab opens
 * with it at once instead of waiting for the server.
 *
 * The app's own code fetches it (mobile/ios/App/App/MailInBackground.swift):
 * the Inbox's first page, its newest messages whole, the unread counts and
 * the mail accounts, as GET /api/mail/ready gives them. The page only shows
 * it, and then loads everything from the server as always. Nothing here runs
 * on the website or in the desktop app.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { appState as app } from '~/lib/app_state'
import { api } from '~/mail/lib/http'
import type { State } from '~/mail/lib/app_state'
import { forgetDeviceMailboxes } from '~/mail/lib/device_mail'
import { forgetPrivateMail } from '~/mail/lib/private_mail'
import { mailLock, setEncryption } from '~/mail/lib/encryption_state'
import { loadMailKeys, openReply } from '~/mail/lib/sealed'
import type { FolderCounts, FullMessage, MailboxCounts, MessageSummary } from '~/mail/lib/mail'

const ReadyMail = registerPlugin<{
  /** Whose mail this phone fetches, if anyone's. */
  status(): Promise<{ account: number | null }>
  /** Starts fetching with this key, the first time right away. */
  begin(options: { account: number; key: string }): Promise<void>
  /** The mail, as JSON, and when it was last known to be current (ms). */
  read(): Promise<{ mail: string | null; at: number }>
  /** Stops fetching and deletes the mail. */
  forget(): Promise<void>
}>('ReadyMail')

/** Only in the iPhone app (versions with the plugin). */
export const fetchesMailWhileClosed =
  Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ReadyMail')

export type Ready = {
  account: number
  at: number
  state: State
  folders: FolderCounts
  /** Missing from an older server. */
  mailboxes?: MailboxCounts
  inbox: { messages: MessageSummary[]; hasMore: boolean }
}

let current: Ready | null = null
/** The newest messages whole, by id. */
let whole = new Map<number, FullMessage>()

/** What the phone has now for whoever is signed in, or null. */
export async function readReadyMail(): Promise<Ready | null> {
  const account = app.user?.id
  if (!fetchesMailWhileClosed || !account) return null
  try {
    const { mail, at } = await ReadyMail.read()
    if (!mail || app.user?.id !== account) return null
    if (current?.account === account && current.at === at) return current
    const { messages, ...rest } = JSON.parse(mail) as Omit<Ready, 'at'> & {
      messages: FullMessage[]
    }
    if (rest.account !== account) return null
    // Kept encrypted, it's opened here, if this phone's keys are unlocked.
    const sealed = rest.state.mail?.encryption
    if (mailLock.value === 'off') setEncryption(sealed)
    await loadMailKeys()
    if (sealed?.keyId && mailLock.value !== 'ready') return null
    rest.inbox = await openReply(rest.inbox)
    const opened = await Promise.all(
      messages.map(async (sealedOne) => {
        const { message } = await openReply({ message: sealedOne }, { kept: true })
        return message
      })
    )
    if (app.user?.id !== account) return null
    current = { ...rest, at }
    whole = new Map(opened.map((message) => [message.id, message]))
    return current
  } catch (error) {
    console.warn('Mail kept ready not read', error)
    return null
  }
}

/** A message to show while the server is asked for it, if it came ahead. */
export function readyMessage(id: number): FullMessage | null {
  const message = whole.get(id)
  return message ? structuredClone(message) : null
}

/** A message changed (read, flagged, moved): so does the one kept here. */
export function patchReady(summary: MessageSummary) {
  const message = whole.get(summary.id)
  if (message) whole.set(summary.id, { ...message, ...summary })
}

/** How often the server hears that the app is still in use. */
const RENEW_EVERY_MS = 24 * 60 * 60_000
type Wants = {
  /** The server fetches mail for them, which the phone keeps ready. */
  server: boolean
  /** The phone fetches from Private mailboxes itself, and wants to be woken for it. */
  own: boolean
}
let wants: Wants = { server: false, own: false }
let kept: { key: string; at: number } | null = null

/**
 * Has the phone woken now and then while the app is closed, for as long as
 * someone with a mail account stays signed in: to fetch the Inbox that the
 * server has, or to look at its Private mailboxes itself. Called whenever the
 * app looks for mail; it asks the server for a key once, then daily to keep it.
 */
export async function keepMailReady(more: Partial<Wants>) {
  wants = { ...wants, ...more }
  const { server, own } = wants
  const account = app.user?.id
  if (!fetchesMailWhileClosed || !account) return
  const key = `${account}/${server}/${own}`
  if (kept?.key === key && Date.now() - kept.at < RENEW_EVERY_MS) return
  try {
    const { account: fetching } = await ReadyMail.status()
    if (server || own) {
      const reply = await api.post<{ allowed: boolean; key: string | null }>('/api/mail/device', {
        renew: fetching === account,
        fetches: own,
      })
      if (app.user?.id !== account) return
      if (reply.key) await ReadyMail.begin({ account, key: reply.key })
      else if (!reply.allowed) await ReadyMail.forget()
    } else if (fetching !== null) await ReadyMail.forget()
    kept = { key, at: Date.now() }
  } catch (error) {
    // Offline, say: the next look for mail tries again.
    console.warn('Mail not kept ready', error)
  }
}

/** Signing out: nothing of this account's mail stays, and no more is fetched. */
export async function forgetReadyMail() {
  current = null
  whole = new Map()
  kept = null
  wants = { server: false, own: false }
  if (fetchesMailWhileClosed) await ReadyMail.forget().catch(() => undefined)
  await forgetDeviceMailboxes()
  await forgetPrivateMail()
}
