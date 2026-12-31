/**
 * Private mailboxes on the website: Gmail and Microsoft 365, fetched and sent
 * from by the page itself, through their own web services. A browser can't
 * open a connection to other providers' mail servers: for those, tunnel/ has
 * the Chatter server pass encrypted bytes along (if it offers that).
 *
 * It's the same as an app's engine to the rest of the Email tab
 * (lib/device_mail.ts), but only lasts as long as the tab: the token is good
 * for about an hour, and is kept in the tab's own storage, never on the
 * server. After that it takes a click to go on.
 */
import { reactive } from 'vue'
import { randomBytes, toB64 } from '@shared/e2ee/bytes'
import { type Host, mailProblem } from '@shared/mail/device/host'
import type { JobResults, MailboxAccess } from '@shared/mail/device/jobs'
import { SignedOutError, type SignInStart } from '@shared/mail/device/oauth'
import { hurry } from '@shared/mail/device/sync'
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
export type WebsiteApps = Partial<Record<OAuthProvider, string | null>> & {
  /** Whether it reaches other providers (EMAIL_WEBSITE_TUNNEL). */
  imap?: boolean
}

const apps = reactive<WebsiteApps>({})

/** Mailboxes at other providers. Only on the website, if the server offers it. */
let others: typeof import('~/mail/lib/tunnel/other_providers') | null = null
const inApp = import.meta.env.MODE === 'native' || import.meta.env.MODE === 'desktop'

export async function setWebsiteApps(now?: WebsiteApps) {
  if (!now) return
  Object.assign(apps, now)
  if (inApp) return
  if (now.imap) others ??= await import('~/mail/lib/tunnel/other_providers')
  else {
    forgetPasswords()
    others = null
  }
}

/** Also what an earlier page kept, whether or not it can be used now. */
function forgetPasswords() {
  others?.forget()
  localStorage.removeItem('chatter:website-mail-passwords')
}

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

type Options = { older: boolean; inbox: boolean; onlySend: boolean }

async function turn(mailbox: string, options: Options): Promise<JobResults['turn']> {
  const { here } = privateMail
  if (!here) throw new Error('Unlock your messages to fetch mail here.')
  const { vault } = here
  const { onlySend } = options
  if (others?.hasPassword(mailbox)) {
    const { turn: takeTurn } = others
    // One that's going on in this tab makes way.
    if (options.inbox) hurry(mailbox)
    return oneAtATime(`chatter-mail-${mailbox}`, () => takeTurn(decode, here, mailbox, options))
  }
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
  if (!vault) return
  const soon = Date.now() + 60_000
  const goes = signedIn().some((mailbox) => {
    const at = nextDue(vault, mailbox)
    return at !== null && at <= soon
  })
  if (goes) event.preventDefault()
})

/* -------------------------------- Signing in ------------------------------- */

const tickets = new Map<string, WebsiteLogin | MailboxAccess>()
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

const nothing = { ticket: null, address: null, problem: null }

async function signIn(
  provider: OAuthProvider,
  address?: string,
  vacation = false,
  resume?: string
) {
  const clientId = apps[provider]
  if (!clientId) return { ...nothing, problem: 'That provider isn’t set up on this website yet.' }
  const redirect = location.origin + RETURN
  const start = startWebsiteSignIn(provider, clientId, redirect, { address, vacation })
  const page = window.open(start.url, '_blank', 'popup,width=520,height=680')
  if (!page && resume && leaveFor(provider, redirect, start, vacation, resume)) {
    // The tab is on its way to the provider: nothing answers here.
    return new Promise<never>(() => {})
  }
  if (!page) {
    const problem =
      'Your browser blocked the sign-in window. Allow pop-ups for Chatter and try again.'
    return { ...nothing, problem }
  }
  const answer = await answerTo(start, page)
  if (answer === null) return nothing
  return finish(provider, clientId, redirect, start, answer, vacation)
}

async function finish(
  provider: OAuthProvider,
  clientId: string,
  redirect: string,
  start: SignInStart,
  answer: string,
  vacation: boolean
) {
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

/* ------------------- Signing in without a window: the tab goes ------------------- */

/**
 * A blocked window (often: the click was too long ago, waiting for the keys)
 * needn't stop it. The tab itself goes to the provider's page, and comes back
 * through mail-signed-in.html to where it was, with what's here kept in the
 * tab's own storage, which outlasts the trip. Only this tab sees it.
 */
const AWAY = 'chatter:mail-sign-in'

type Away = {
  /** Which sign-in the answer has to be for (mail-signed-in.js checks). */
  state: string
  /** Where in Chatter to come back to (mail-signed-in.js goes there). */
  back: string
  provider: OAuthProvider
  redirect: string
  start: SignInStart
  vacation: boolean
  /** Resume (lib/device_mail.ts), as JSON. */
  resume: string
  at: number
  /** What came after the "#", put here by mail-signed-in.js. */
  answer?: string
}

/** False if the tab can't keep it, and so can't go. */
function leaveFor(
  provider: OAuthProvider,
  redirect: string,
  start: SignInStart,
  vacation: boolean,
  resume: string
) {
  const back = location.pathname + location.search
  const away: Away = {
    state: start.state,
    back,
    provider,
    redirect,
    start,
    vacation,
    resume,
    at: Date.now(),
  }
  try {
    sessionStorage.setItem(AWAY, JSON.stringify(away))
  } catch {
    return false
  }
  location.assign(start.url)
  return true
}

/**
 * Back from the provider's page: its sign-in, finished, with what it was for.
 * Null if this tab didn't go, or came back without an answer (the person went
 * back instead): that one's dropped. Taken once.
 */
export async function takeSignInReturn(): Promise<{
  provider: OAuthProvider
  resume: string
  ticket: string | null
  address: string | null
  problem: string | null
} | null> {
  let away: Away | null = null
  try {
    away = JSON.parse(sessionStorage.getItem(AWAY) ?? 'null') as Away | null
    sessionStorage.removeItem(AWAY)
  } catch {
    return null
  }
  if (!away?.answer || Date.now() - away.at > WAIT_MS) return null
  const { provider, redirect, start, answer, vacation, resume } = away
  const clientId = apps[provider]
  if (!clientId) {
    return {
      provider,
      resume,
      ...nothing,
      problem: 'That provider isn’t set up on this website yet.',
    }
  }
  return {
    provider,
    resume,
    ...(await finish(provider, clientId, redirect, start, answer, vacation)),
  }
}

/** With servers and a password: tried now, and kept by `keep`. */
async function signInWith(access: MailboxAccess) {
  const problem = await others!.check(decode, access)
  if (problem) return { ticket: null, address: null, problem }
  const ticket = toB64(randomBytes(18))
  tickets.set(ticket, access)
  return { ticket, address: null, problem: null }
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

/** The mailboxes this page can fetch and send for now. */
const signedIn = () => [
  ...Object.entries(kept?.mailboxes ?? {}).flatMap(([name, login]) => (usable(login) ? name : [])),
  ...(others?.kept().mailboxes ?? []),
]

export const websiteEngine: Engine = {
  async status() {
    return {
      account: kept?.account ?? others?.kept().account ?? null,
      mailboxes: signedIn(),
      providers: (['google', 'microsoft'] as const).filter((provider) => apps[provider]),
      passwords: others !== null,
    }
  },

  /** The page has the vault open itself. */
  async useKeys() {},

  async signIn({ access, provider, address, vacation, resume }) {
    if (access && others) return signInWith(JSON.parse(access) as MailboxAccess)
    if (!provider) {
      const problem = 'The website can’t sign in there. Use Chatter’s iPhone or computer app.'
      return { ticket: null, address: null, problem }
    }
    return signIn(provider, address, vacation, resume)
  },

  async keep({ ticket, account, mailbox }) {
    const login = tickets.get(ticket)
    if (!login) throw new Error('Sign in again.')
    tickets.delete(ticket)
    if ('incoming' in login) {
      const { here } = privateMail
      if (!others || !here) throw new Error('Unlock your messages first.')
      return others.keep(here.keys, account, mailbox, login)
    }
    const before = kept?.account === account ? kept.mailboxes : {}
    keep({ account, mailboxes: { ...before, [mailbox]: login } })
  },

  async forget({ mailbox }) {
    if (mailbox !== undefined) {
      others?.forget(mailbox)
      return drop(mailbox)
    }
    forgetPasswords()
    keep(null)
  },

  async turn({ mailbox, older, inbox, onlySend }) {
    return { result: JSON.stringify(await turn(mailbox, { older, inbox, onlySend })) }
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
