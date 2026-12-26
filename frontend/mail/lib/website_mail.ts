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
import { fromB64, randomBytes, toB64 } from '@shared/e2ee/bytes'
import type { MailPublicKey } from '@shared/e2ee/mail'
import type { Chatter } from '@shared/mail/device/courier_api'
import { fromBase64, ascii, type Host, mailProblem } from '@shared/mail/device/host'
import type { JobResults, MailboxAccess, OutgoingDraft } from '@shared/mail/device/jobs'
import { SignedOutError } from '@shared/mail/device/oauth'
import { type Attempt, type Report, tell } from '@shared/mail/device/outbox'
import { type Fetch, GmailApi, GraphApi, type ProviderApi } from '@shared/mail/device/provider_api'
import type { SealingKeys } from '@shared/mail/device/seal_message'
import { NotAllowedError, readVacation, writeVacation } from '@shared/mail/device/vacation'
import {
  type WebsiteLogin,
  answers,
  finishWebsiteSignIn,
  freshWebsiteLogin,
  startWebsiteSignIn,
} from '@shared/mail/device/website_sign_in'
import { sendThrough, syncInbox } from '@shared/mail/device/website_sync'
import type { Engine, OAuthProvider } from '~/mail/lib/device_mail'
import { api } from '~/mail/lib/http'
import { openedParts } from '~/mail/lib/sealed'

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

function drop(mailbox: number) {
  if (!kept) return
  const mailboxes = { ...kept.mailboxes }
  delete mailboxes[mailbox]
  keep({ ...kept, mailboxes })
}

/** The provider's service, signed in to for this mailbox. */
async function serviceFor(
  mailbox: number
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

/* --------------------------- The Chatter server --------------------------- */

let keys: SealingKeys | null = null
let deviceKey: { key: string; until: number } | null = null

/** The page's own key for bringing mail in: the server gives it for two hours. */
async function keyNow() {
  if (!deviceKey || deviceKey.until < Date.now()) {
    const { key } = await api.post<{ key: string }>('/api/mail/device', { website: true })
    deviceKey = { key, until: Date.now() + 100 * 60_000 }
  }
  return deviceKey.key
}

const pageKey = { now: keyNow, drop: () => void (deviceKey = null) }

async function chatter(): Promise<Chatter> {
  const headers = { Authorization: `Bearer ${await keyNow()}`, Accept: 'application/json' }
  const ask = async (path: string, init: RequestInit) => {
    const reply = await fetch(path, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string>) },
      credentials: 'omit',
      signal: AbortSignal.timeout(5 * 60_000),
    })
    if (reply.status === 401) deviceKey = null
    return { status: reply.status, body: (await reply.json().catch(() => null)) as unknown }
  }
  return {
    request: (method, path, body) =>
      ask(path, {
        method,
        ...(body !== undefined && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      }),
    upload: (path, bytes) => {
      const body = new FormData()
      body.append('file', new Blob([new Uint8Array(bytes)]), 'file')
      return ask(path, { method: 'POST', body })
    },
  }
}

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

async function sync(mailbox: number, older: boolean): Promise<JobResults['sync']> {
  if (!keys) throw new Error('Unlock your messages to fetch mail here.')
  const sealing = keys
  if (others?.hasPassword(mailbox)) {
    const { sync: fetchThere } = others
    // Two at most, in all tabs: each holds one of the few connections a browser has per server.
    return oneAtATime(`chatter-mail-tunnel-${mailbox % 2}`, () =>
      fetchThere(pageKey, sealing, mailbox, older)
    )
  }
  try {
    const { provider } = await serviceFor(mailbox)
    const server = await chatter()
    return await oneAtATime(`chatter-mail-${mailbox}`, () =>
      syncInbox(provider, server, sealing, {
        accountId: mailbox,
        messageIdOf: async (id) => {
          const { body } = await openedParts(id)
          return body.messageId
        },
        decode,
      })
    )
  } catch (error) {
    if (!(error instanceof SignedOutError)) throw error
    return { fetched: 0, busy: false, more: false, problem: null }
  }
}

/* --------------------------------- Sending -------------------------------- */

type Held = {
  salt: string
  mailbox: number
  draft: OutgoingDraft
  sentFolder: string | null
  at: number
  problem: string | null
  /** How it went, if the server couldn't be told yet. */
  report: Report | null
  going: boolean
}

const held = new Map<number, Held>()
const RETRY_MS = 30_000
let alarm: ReturnType<typeof setTimeout> | undefined

function lookAgain() {
  clearTimeout(alarm)
  const waits = [...held.values()].filter(({ going }) => !going).map(({ at }) => at - Date.now())
  if (!waits.length) return
  alarm = setTimeout(sendDue, Math.min(Math.max(0, Math.min(...waits)), 10_000))
}

function sendDue() {
  for (const [id, message] of held) {
    if (!message.going && message.at <= Date.now()) void go(id, message)
  }
  lookAgain()
}

async function attemptNow(id: number, message: Held): Promise<Attempt> {
  const server = await chatter()
  if (message.report) return tell(server, id, message.report)
  if (others?.hasPassword(message.mailbox)) {
    if (!keys) throw new Error('Unlock your messages to send mail here.')
    const { salt, mailbox, draft: written, sentFolder } = message
    const waiting = { id, salt }
    return others.send(pageKey, keys, mailbox, { message: waiting, draft: written, sentFolder })
  }
  const { provider } = await serviceFor(message.mailbox)
  const { files, ...draft } = message.draft
  const contents = files.map((file) => ({ ...file, content: fromBase64(ascii(file.content)) }))
  return sendThrough(
    provider,
    server,
    keys!,
    { id, salt: message.salt },
    { ...draft, files: contents },
    () => toB64(randomBytes(18))
  )
}

async function go(id: number, message: Held) {
  message.going = true
  const outcome = await attemptNow(id, message).catch((error: unknown): Attempt => ({
    state: 'waiting',
    problem: mailProblem(error, 'outgoing'),
  }))
  message.going = false
  if (outcome.state === 'waiting' || outcome.state === 'unreported') {
    message.report = outcome.state === 'unreported' ? outcome.report : message.report
    message.problem = outcome.state === 'waiting' ? outcome.problem : null
    message.at = Date.now() + RETRY_MS
  } else if (held.get(id) === message) held.delete(id)
  lookAgain()
}

// Leaving the page while something goes would leave open whether it went.
globalThis.addEventListener?.('beforeunload', (event) => {
  const soon = Date.now() + 60_000
  const going = [...held.values()].some(
    ({ going: now, report, problem, at }) => now || report || (!problem && at <= soon)
  )
  if (going) event.preventDefault()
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

/** With servers and a password: tried now, and kept by `keep`. */
async function signInWith(access: MailboxAccess) {
  if (!keys) throw new Error('Unlock your messages first.')
  const problem = await others!.check(pageKey, access)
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

export const websiteEngine: Engine = {
  async status() {
    const signedIn = Object.entries(kept?.mailboxes ?? {})
      .filter(([, login]) => usable(login))
      .map(([id]) => Number(id))
    const more = others?.kept()
    return {
      account: kept?.account ?? more?.account ?? null,
      mailboxes: [...signedIn, ...(more?.mailboxes ?? [])],
      providers: (['google', 'microsoft'] as const).filter((provider) => apps[provider]),
      passwords: others !== null,
    }
  },

  async useKeys({ publicKey, hashKey }) {
    if (!publicKey || !hashKey) return
    keys = { publicKey: JSON.parse(publicKey) as MailPublicKey, hashKey: fromB64(hashKey) }
  },

  async signIn({ access, provider, address, vacation }) {
    if (access && others) return signInWith(JSON.parse(access) as MailboxAccess)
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
    if ('incoming' in login) {
      return others!.keep(keys!, account, mailbox, login)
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
    held.clear()
    keys = null
    deviceKey = null
  },

  async sync({ mailbox, older }) {
    return { result: JSON.stringify(await sync(mailbox, older)) }
  },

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

  async hold({ message, salt, mailbox, in: after, draft, sentFolder }) {
    const now = held.get(message)
    // The same again, or one that's just going: nothing new.
    if (now && (now.salt === salt || now.going || now.report)) return
    held.set(message, {
      salt,
      mailbox,
      draft: JSON.parse(draft) as OutgoingDraft,
      sentFolder,
      at: Date.now() + Math.max(0, after),
      problem: null,
      report: null,
      going: false,
    })
    lookAgain()
  },

  async letGo({ message }) {
    const now = held.get(message)
    if (now && !now.going && !now.report) held.delete(message)
  },

  async held() {
    const messages = [...held].map(([message, { salt, problem }]) => ({ message, salt, problem }))
    return { messages }
  },
}
