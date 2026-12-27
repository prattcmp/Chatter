/**
 * Private mailboxes on the website: Gmail and Microsoft 365, fetched and sent
 * from by the page itself, through their own web services (a browser can't
 * speak IMAP, so other providers need the apps).
 *
 * It's the same as an app's engine to the rest of the Email tab
 * (lib/device_mail.ts), but only lasts as long as the tab: the token is good
 * for about an hour, and is kept in the tab's own storage, never on the
 * server. After that it takes a click to go on.
 */
import { reactive } from 'vue'
import { randomBytes, toB64 } from '@shared/e2ee/bytes'
import { type Host, mailProblem } from '@shared/mail/device/host'
import type { JobResults } from '@shared/mail/device/jobs'
import { SignedOutError } from '@shared/mail/device/oauth'
import { type Fetch, GmailApi, GraphApi, type ProviderApi } from '@shared/mail/device/provider_api'
import { NotAllowedError, readVacation, writeVacation } from '@shared/mail/device/vacation'
import { type Attempt, dueFrom, nextDue } from '@shared/mail/private/outbox'
import {
  type WebsiteLogin,
  answers,
  finishWebsiteSignIn,
  freshWebsiteLogin,
  startWebsiteSignIn,
} from '@shared/mail/device/website_sign_in'
import { sendThrough, syncInbox } from '@shared/mail/device/website_sync'
import type { Engine, OAuthProvider } from '~/mail/lib/device_mail'
import { privateMail } from '~/mail/lib/private_mail'

/** How the website is registered with each provider (GET /api/mail/state). */
export type WebsiteApps = Partial<Record<OAuthProvider, string | null>>

const apps = reactive<WebsiteApps>({})
export const setWebsiteApps = (now: WebsiteApps = {}) => void Object.assign(apps, now)

/** Registered with the providers as this website's return address. */
const RETURN = '/mail-signed-in.html'
const CHANNEL = 'chatter-mail-sign-in'
const KEPT = 'chatter:website-mail'

const fetcher: Fetch = (url, init) =>
  fetch(url, {
    ...init,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error',
    signal: AbortSignal.timeout(5 * 60_000),
  })

/* ----------------------------------- Kept ---------------------------------- */

type Kept = { account: number; mailboxes: Record<string, WebsiteLogin> }

let kept: Kept | null = null
try {
  // After a reload. Microsoft's longer sign-in isn't written down.
  kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Kept | null
} catch {
  kept = null
}

function keep(next: Kept | null) {
  kept = next
  try {
    if (!next) return sessionStorage.removeItem(KEPT)
    const mailboxes = Object.fromEntries(
      Object.entries(next.mailboxes).map(([id, login]) => [id, { ...login, refreshToken: null }])
    )
    sessionStorage.setItem(KEPT, JSON.stringify({ ...next, mailboxes }))
  } catch {
    // Only until the page is left.
  }
}

/** Still good, or good again without asking the person. */
const usable = (login: WebsiteLogin) => login.until > Date.now() || login.refreshToken !== null

function drop(mailbox: string) {
  if (!kept) return
  const mailboxes = { ...kept.mailboxes }
  delete mailboxes[mailbox]
  keep({ ...kept, mailboxes })
}

/** The provider's service, signed in to for this mailbox. */
async function serviceFor(
  mailbox: string
): Promise<{ login: WebsiteLogin; provider: ProviderApi }> {
  const login = kept?.mailboxes[mailbox]
  if (!kept || !login) throw new Error('This website isn’t signed in to that mailbox.')
  try {
    const now = await freshWebsiteLogin(fetcher, apps[login.provider]!, login)
    if (now !== login) keep({ ...kept, mailboxes: { ...kept.mailboxes, [mailbox]: now } })
    const { provider, token } = now
    return {
      login: now,
      provider: provider === 'google' ? new GmailApi(token, fetcher) : new GraphApi(token, fetcher),
    }
  } catch (error) {
    if (error instanceof SignedOutError) drop(mailbox)
    throw error
  }
}

/* ----------------------------------- Turns --------------------------------- */

const decode: Host['decode'] = (bytes, charset) => {
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** One tab at a time, and one turn at a time in it. */
const oneAtATime = <T>(name: string, work: () => Promise<T>): Promise<T> =>
  navigator.locks ? (navigator.locks.request(name, work) as Promise<T>) : work()

async function turn(mailbox: string, onlySend: boolean): Promise<JobResults['turn']> {
  const vault = privateMail.here?.vault
  if (!vault) throw new Error('Unlock your messages to fetch mail here.')
  const nothing = { fetched: 0, more: false, problem: null }
  const sent: Attempt[] = []
  try {
    const { provider } = await serviceFor(mailbox)
    return await oneAtATime(`chatter-mail-${mailbox}`, async () => {
      await vault.sync()
      for (const name of dueFrom(vault, mailbox)) {
        sent.push(await sendThrough(provider, vault, name, () => toB64(randomBytes(18))))
      }
      const synced = onlySend ? nothing : await syncInbox(provider, vault, mailbox, { decode })
      return { ...synced, sent, next: nextDue(vault, mailbox) }
    })
  } catch (error) {
    // The notice above the Inbox asks to sign in again.
    if (!(error instanceof SignedOutError)) throw error
    return { ...nothing, sent, next: nextDue(vault, mailbox) }
  }
}

// Leaving the page while something goes would leave open whether it went.
globalThis.addEventListener?.('beforeunload', (event) => {
  const vault = privateMail.here?.vault
  if (!vault || !kept) return
  const soon = Date.now() + 60_000
  const goes = Object.entries(kept.mailboxes).some(([mailbox, login]) => {
    const at = usable(login) ? nextDue(vault, mailbox) : null
    return at !== null && at <= soon
  })
  if (goes) event.preventDefault()
})

/* -------------------------------- Signing in ------------------------------- */

const tickets = new Map<string, WebsiteLogin>()
const WAIT_MS = 10 * 60_000

/** What the provider's page came back with. Null: its window was closed. */
function answerTo(start: ReturnType<typeof startWebsiteSignIn>, page: Window) {
  return new Promise<string | null>((resolve) => {
    const channel = new BroadcastChannel(CHANNEL)
    const begun = Date.now()
    let closedFor = 0
    const done = (answer: string | null) => {
      clearInterval(timer)
      channel.close()
      resolve(answer)
    }
    channel.addEventListener('message', ({ data }) => {
      if (typeof data === 'string' && answers(start, data)) done(data)
    })
    const timer = setInterval(() => {
      // A provider's page can look closed when it isn't. This one having the focus says it is.
      closedFor = page.closed && document.hasFocus() ? closedFor + 1 : 0
      if (closedFor > 4 || Date.now() - begun > WAIT_MS) done(null)
    }, 1000)
  })
}

async function signIn(provider: OAuthProvider, address?: string, vacation = false) {
  const nothing = { ticket: null, address: null, problem: null }
  const clientId = apps[provider]
  if (!clientId) return { ...nothing, problem: 'That provider isn’t set up on this website yet.' }
  const redirect = location.origin + RETURN
  const start = startWebsiteSignIn(provider, clientId, redirect, { address, vacation })
  const page = window.open(start.url, '_blank', 'popup,width=520,height=680')
  if (!page) {
    const problem =
      'Your browser blocked the sign-in window. Allow pop-ups for Chatter and try again.'
    return { ...nothing, problem }
  }
  const answer = await answerTo(start, page)
  if (answer === null) return nothing
  try {
    const args = [fetcher, provider, clientId, redirect, start, answer, vacation] as const
    const login = await finishWebsiteSignIn(...args)
    if (!login) return nothing
    const ticket = toB64(randomBytes(18))
    tickets.set(ticket, login)
    return { ticket, address: login.address, problem: null }
  } catch (error) {
    const said = error instanceof Error && !('kind' in error) ? error.message : null
    return { ...nothing, problem: said ?? mailProblem(error, 'incoming') }
  }
}

/** Gmail's and Microsoft's vacation replies are set the same way as in the apps. */
const host = {
  api: async (method: string, url: string, token: string, body: string | null) => {
    const reply = await fetcher(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== null && { 'Content-Type': 'application/json' }),
      },
      ...(body !== null && { body }),
    })
    return {
      status: reply.status,
      body: decode(new Uint8Array(await reply.arrayBuffer()), 'utf-8'),
    }
  },
} as Host

export const websiteEngine: Engine = {
  async status() {
    const mailboxes = Object.entries(kept?.mailboxes ?? {})
    return {
      account: kept?.account ?? null,
      mailboxes: mailboxes.filter(([, login]) => usable(login)).map(([name]) => name),
      providers: (['google', 'microsoft'] as const).filter((provider) => apps[provider]),
    }
  },

  /** The page has the vault open itself. */
  async useKeys() {},

  async signIn({ provider, address, vacation }) {
    if (!provider) {
      const problem = 'The website can’t sign in there. Use Chatter’s iPhone or computer app.'
      return { ticket: null, address: null, problem }
    }
    return signIn(provider, address, vacation)
  },

  async keep({ ticket, account, mailbox }) {
    const login = tickets.get(ticket)
    if (!login) throw new Error('Sign in again.')
    tickets.delete(ticket)
    const before = kept?.account === account ? kept.mailboxes : {}
    keep({ account, mailboxes: { ...before, [mailbox]: login } })
  },

  async forget({ mailbox }) {
    if (mailbox !== undefined) return drop(mailbox)
    keep(null)
  },

  async turn({ mailbox, onlySend }) {
    return { result: JSON.stringify(await turn(mailbox, onlySend)) }
  },

  /** The page keeps the time itself (lib/device_mail.ts). */
  async due() {},

  async vacation({ mailbox, set }) {
    const answer = { vacation: null, allowed: true, problem: null }
    const result = async (): Promise<JobResults['vacation']> => {
      const { login } = await serviceFor(mailbox)
      if (!login.vacation) return { ...answer, allowed: false }
      try {
        const { provider, token } = login
        if (set) await writeVacation(host, provider, token, JSON.parse(set))
        return { ...answer, vacation: await readVacation(host, provider, token) }
      } catch (error) {
        if (error instanceof NotAllowedError) return { ...answer, allowed: false }
        return { ...answer, problem: mailProblem(error, 'outgoing') }
      }
    }
    return { result: JSON.stringify(await result()) }
  },
}
