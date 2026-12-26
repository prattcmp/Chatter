/**
 * Mailboxes this computer fetches and sends from itself, for people whose
 * Chatter server only keeps what it can't read. (Not to be confused with
 * mailboxes kept on this computer alone: engine.ts.)
 *
 * The sign-ins stay in this process and in one file encrypted with the
 * system's keychain. The page can add, use and remove them, but never gets one
 * back (`signIn` gives it a ticket). The work is done in a process of its own
 * (mail_worker/main.ts), started when there's any.
 *
 * Gmail and Microsoft 365 sign in in the browser, which comes back to a port
 * on 127.0.0.1 (RFC 8252).
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  app,
  ipcMain,
  safeStorage,
  shell,
  utilityProcess,
  type IpcMainInvokeEvent,
  type UtilityProcess,
} from 'electron'
import { listenForPage } from './handback'

type Provider = 'google' | 'microsoft'
type OAuthApp = { clientId: string; clientSecret?: string }
export type OAuthApps = Partial<Record<Provider, OAuthApp>>

/** MailboxAccess (shared/mail/device/jobs.ts), as far as this process looks into it. */
type Access = { login: { user: string; refreshToken?: string } }
type Saved = {
  account: number
  /** For the Chatter server: brings mail in, and nothing else (MailDeviceService). */
  key: string | null
  /** What mail is sealed with. Nothing here opens any. */
  publicKey: unknown
  hashKey: string | null
  mailboxes: Record<string, Access>
}
type Done = { result?: unknown; refreshToken?: string | null; problem?: string }

const FILE = () => join(app.getPath('userData'), 'device-mail.bin')
/** While the app runs, whether or not a window shows. The page looks more often while it does. */
const EVERY_MS = 5 * 60_000
/** A sign-in the page never came back for. */
const TICKET_MS = 10 * 60_000

/* ---------------------------------- Kept --------------------------------- */

let saved: Promise<Saved | null> | null = null

function load() {
  saved ??= (async () => {
    try {
      const { result } = await safeStorage.decryptStringAsync(await readFile(FILE()))
      return JSON.parse(result) as Saved
    } catch {
      return null
    }
  })()
  return saved
}

/** One change at a time, so none is lost. */
let changing: Promise<unknown> = Promise.resolve()
function change(work: (now: Saved | null) => Saved | null) {
  const next = changing.then(async () => {
    const now = work(await load())
    saved = Promise.resolve(now)
    if (!now) return rm(FILE(), { force: true })
    // Without a keychain (some Linux desktops) it's only kept until the app quits.
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return
    await mkdir(app.getPath('userData'), { recursive: true })
    const sealed = await safeStorage.encryptStringAsync(JSON.stringify(now))
    await writeFile(`${FILE()}.tmp`, sealed, { mode: 0o600 })
    await rename(`${FILE()}.tmp`, FILE())
  })
  changing = next.catch(() => undefined)
  return next
}

const fresh = (account: number): Saved => ({
  account,
  key: null,
  publicKey: null,
  hashKey: null,
  mailboxes: {},
})

/* --------------------------------- Working -------------------------------- */

let worker: UtilityProcess | null = null
let last = 0
const waiting = new Map<number, (done: Done) => void>()

function start() {
  const child = utilityProcess.fork(join(__dirname, 'mail_worker.js'), [], {
    serviceName: 'Chatter Mail',
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH ?? '',
      ...(!app.isPackaged && process.env.CHATTER_TEST_CA
        ? { CHATTER_TEST_CA: process.env.CHATTER_TEST_CA }
        : {}),
    },
  })
  child.on('message', ({ id, ...done }: Done & { id: number }) => {
    waiting.get(id)?.(done)
    waiting.delete(id)
  })
  child.on('exit', () => {
    if (worker === child) worker = null
    for (const answer of waiting.values()) answer({ problem: 'Mail stopped working. Try again.' })
    waiting.clear()
  })
  return child
}

let server = ''
let apps: OAuthApps = {}

async function run(job: object): Promise<Done> {
  worker ??= start()
  const id = ++last
  const { key = null } = (await load()) ?? {}
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    worker!.postMessage({ id, job, apps, server, key })
  })
}

/** A job on a mailbox this computer has. */
async function runOn(mailbox: number, job: object): Promise<Done> {
  const now = await load()
  const access = now?.mailboxes[mailbox]
  if (!access) return { problem: 'This computer isn’t signed in to that mailbox.' }
  const done = await run({ ...job, access })
  const { refreshToken } = done
  if (refreshToken) {
    // Microsoft gives a new one each time, and the old one ends.
    await change((then) => {
      const same = then?.mailboxes[mailbox]
      if (then && same?.login.refreshToken === access.login.refreshToken && same) {
        same.login.refreshToken = refreshToken
      }
      return then
    })
  }
  return done
}

/** One turn at a time for each mailbox: asked again meanwhile, one more follows. */
const turns = new Map<number, Promise<Done>>()

async function sync(mailbox: number, older: boolean): Promise<Done> {
  const under = turns.get(mailbox)
  if (under) return under
  const turn = (async () => {
    const now = await load()
    if (!now?.publicKey || !now.hashKey) {
      return { problem: 'Open the Email tab and unlock your messages to fetch mail here.' }
    }
    const { publicKey, hashKey } = now
    return runOn(mailbox, { kind: 'sync', accountId: mailbox, publicKey, hashKey, older })
  })().finally(() => turns.delete(mailbox))
  turns.set(mailbox, turn)
  return turn
}

/* --------------------------------- Sending -------------------------------- */

/**
 * Mail that waits to go, as the page handed it over: only while the app runs,
 * and only in this process's memory. Whether this computer is the one that
 * sends it is settled with the Chatter server at each attempt
 * (shared/mail/device/outbox.ts), so having it twice, or here and on a phone,
 * does no harm.
 */
type Held = {
  salt: string
  mailbox: number
  draft: unknown
  sentFolder: string | null
  /** When to try (ms since 1970). */
  at: number
  /** Why it hasn't gone yet. */
  problem: string | null
  /** How an attempt went that the server couldn't be told of: said first, before anything else. */
  report: object | null
  going: boolean
}
type Attempt = { state: string; problem?: string | null; report?: object }

const held = new Map<number, Held>()
const RETRY_MS = 30_000
/** Longer than this, and a computer that slept would wake up to a timer that slept too. */
const LOOK_MS = 10_000
let alarm: ReturnType<typeof setTimeout> | null = null

function lookAgain() {
  if (alarm) clearTimeout(alarm)
  alarm = null
  const waits = [...held.values()].filter(({ going }) => !going).map(({ at }) => at - Date.now())
  if (waits.length) {
    alarm = setTimeout(sendDue, Math.min(Math.max(0, Math.min(...waits)), LOOK_MS))
  }
}

function sendDue() {
  for (const [id, message] of held) {
    if (!message.going && message.at <= Date.now()) void go(id, message)
  }
  lookAgain()
}

async function go(id: number, message: Held) {
  message.going = true
  const { salt, mailbox, draft, sentFolder, report } = message
  const { result, problem } = report
    ? await run({ kind: 'report', id, report })
    : await runOn(mailbox, { kind: 'send', message: { id, salt }, draft, sentFolder })
  message.going = false
  const { state, ...said } = (result ?? { state: 'waiting', problem }) as Attempt
  if (state === 'waiting' || state === 'unreported') {
    message.report = said.report ?? null
    message.problem = said.problem ?? null
    message.at = Date.now() + RETRY_MS
  } else if (held.get(id) === message) held.delete(id)
  lookAgain()
}

/** Whether anything goes within a minute, or is just going. Not what couldn't go lately. */
const sendsSoon = () =>
  [...held.values()].some(
    ({ going, report, problem, at }) => going || report || (!problem && at <= Date.now() + 60_000)
  )
let waitedAt = 0

/** For quitting: what was just sent goes first. Null: there's nothing to wait for, or it waited. */
export function finishSending(): Promise<void> | null {
  if (!sendsSoon() || Date.now() - waitedAt < 5000) return null
  const until = Date.now() + 75_000
  return (async () => {
    while (sendsSoon() && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    waitedAt = Date.now()
  })()
}

let timer: ReturnType<typeof setInterval> | null = null

/** Goes on fetching while the app runs, if this computer has any mailbox. */
export function startDeviceMail(config: { server: string; apps?: OAuthApps }) {
  server = config.server
  apps = config.apps ?? {}
  timer = setInterval(async () => {
    const now = await load()
    for (const id of Object.keys(now?.mailboxes ?? {})) await sync(Number(id), true)
  }, EVERY_MS)
}

export function stopDeviceMail() {
  if (timer) clearInterval(timer)
  if (alarm) clearTimeout(alarm)
  worker?.kill()
}

/* -------------------------------- Signing in ------------------------------- */

const tickets = new Map<string, { access: Access; at: number }>()

function ticketFor(access: Access) {
  const now = Date.now()
  for (const [id, { at }] of tickets) if (now - at > TICKET_MS) tickets.delete(id)
  const ticket = randomBytes(24).toString('base64url')
  tickets.set(ticket, { access, at: now })
  return ticket
}

type SignedIn = { ticket: string | null; address: string | null; problem: string | null }
const failed = (problem: string): SignedIn => ({ ticket: null, address: null, problem })

async function signInWithPassword(access: Access): Promise<SignedIn> {
  const { result, problem } = await run({ kind: 'check', access })
  const wrong = problem ?? (result as { problem: string | null }).problem
  if (wrong) return failed(wrong)
  return { ticket: ticketFor(access), address: null, problem: null }
}

async function signInAt(provider: Provider, address?: string, vacation = false): Promise<SignedIn> {
  const page = await listenForPage()
  // Microsoft only allows the name, Google either; the port is this moment's.
  const redirect = `http://${provider === 'microsoft' ? 'localhost' : '127.0.0.1'}:${page.port}`
  const begun = await run({ kind: 'startSignIn', provider, redirect, address, vacation })
  if (!begun.result) {
    page.stop()
    return failed(begun.problem ?? 'That didn’t work. Try again.')
  }
  const begin = begun.result as { url: string }
  await shell.openExternal(begin.url)
  const callback = await page.answer
  if (!callback) return { ticket: null, address: null, problem: null }
  const { result, problem } = await run({
    kind: 'finishSignIn',
    provider,
    redirect,
    start: begin,
    callback,
    vacation,
  })
  if (problem) return failed(problem)
  const signedIn = result as { access: Access; address: string } | null
  if (!signedIn) return { ticket: null, address: null, problem: null }
  return { ticket: ticketFor(signedIn.access), address: signedIn.address, problem: null }
}

/* ------------------------- The page's requests (IPC) ----------------------- */

const isId = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0
const text = (value: unknown) => (typeof value === 'string' ? value : null)

export function registerDeviceMailIpc(fromApp: (event: IpcMainInvokeEvent) => boolean) {
  const handle = (name: string, work: (options: Record<string, unknown>) => unknown) =>
    ipcMain.handle(`device-mail:${name}`, (event, options: unknown) => {
      if (!fromApp(event)) throw new Error('Only for the app’s own pages')
      return work((options ?? {}) as Record<string, unknown>)
    })

  handle('status', async () => {
    const now = await load()
    return {
      account: now?.account ?? null,
      mailboxes: Object.keys(now?.mailboxes ?? {}).map(Number),
      providers: Object.keys(apps),
      hasKey: Boolean(now?.key),
    }
  })

  handle('useKeys', ({ account, publicKey, hashKey, key }) => {
    if (!isId(account)) return
    return change((now) => {
      const next = now?.account === account ? now : fresh(account)
      if (text(publicKey) && text(hashKey)) {
        Object.assign(next, { publicKey: JSON.parse(text(publicKey)!), hashKey })
      }
      if (text(key)) next.key = text(key)
      return next
    })
  })

  handle('signIn', async ({ access, provider, address, vacation }): Promise<SignedIn> => {
    try {
      if (text(access)) return await signInWithPassword(JSON.parse(text(access)!) as Access)
      if (provider !== 'google' && provider !== 'microsoft') return failed('Choose a provider.')
      return await signInAt(provider, text(address) ?? undefined, vacation === true)
    } catch {
      return failed('That didn’t work. Try again.')
    }
  })

  handle('keep', ({ ticket, account, mailbox }) => {
    const kept = tickets.get(text(ticket) ?? '')
    if (!kept || !isId(account) || !isId(mailbox)) throw new Error('Sign in again.')
    tickets.delete(text(ticket)!)
    return change((now) => {
      const next = now?.account === account ? now : fresh(account)
      next.mailboxes[mailbox] = kept.access
      return next
    })
  })

  handle('forget', ({ mailbox }) =>
    change((now) => {
      // Signing out of Chatter: everything goes.
      if (!now || !isId(mailbox)) return null
      delete now.mailboxes[mailbox]
      return now
    })
  )

  const answered = ({ result, problem }: Done) => {
    if (problem) throw new Error(problem)
    return { result: JSON.stringify(result) }
  }
  handle('sync', async ({ mailbox, older }) => {
    if (!isId(mailbox)) throw new Error('Which mailbox?')
    return answered(await sync(mailbox, older !== false))
  })
  /** Reads the provider's own vacation reply, or with `set` changes it. */
  handle('vacation', async ({ mailbox, set }) => {
    if (!isId(mailbox)) throw new Error('Which mailbox?')
    const job = { kind: 'vacation', ...(text(set) && { set: JSON.parse(text(set)!) }) }
    return answered(await runOn(mailbox, job))
  })
  /** `in`: how long until it goes (ms), so this computer's clock doesn't matter. */
  handle('hold', ({ message, salt, mailbox, draft, sentFolder, ...options }) => {
    if (!isId(message) || !isId(mailbox) || !text(salt) || !text(draft)) {
      throw new Error('Which message?')
    }
    const now = held.get(message)
    // The same again, or one that's just going: nothing new.
    if (now && (now.salt === salt || now.going || now.report)) return
    held.set(message, {
      salt: text(salt)!,
      mailbox,
      draft: JSON.parse(text(draft)!),
      sentFolder: text(sentFolder),
      at: Date.now() + Math.max(0, Number(options.in) || 0),
      problem: null,
      report: null,
      going: false,
    })
    lookAgain()
  })
  handle('letGo', ({ message }) => {
    const now = isId(message) ? held.get(message) : null
    if (now && !now.going && !now.report) held.delete(Number(message))
  })
  handle('held', () => ({
    messages: [...held].map(([message, { salt, problem }]) => ({ message, salt, problem })),
  }))
}
