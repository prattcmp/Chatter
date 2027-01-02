/**
 * Private mailboxes: this computer fetches and sends from them itself, and
 * shares what it has with the person's other devices through a vault the
 * Chatter server can't read. (Not to be confused with mailboxes kept on this
 * computer alone: engine.ts.)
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
  /** Opens the vault (MailVaultKeysText), and nothing else of the person's. */
  vault: object | null
  /** By their names in the vault, the same on every device. */
  mailboxes: Record<string, Access>
}
type Done = { result?: unknown; refreshToken?: string | null; problem?: string }

const FILE = () => join(app.getPath('userData'), 'private-mail.bin')
/** This computer's copy of the vault, which only the vault's key opens (mail_worker/main.ts). */
const VAULT_FILE = () => join(app.getPath('userData'), 'private-mail.log')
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

const fresh = (account: number): Saved => ({ account, vault: null, mailboxes: {} })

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
      CHATTER_SERVER: server,
      CHATTER_VAULT_FILE: VAULT_FILE(),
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

function run(job: object): Promise<Done> {
  worker ??= start()
  const id = ++last
  return new Promise((resolve) => {
    waiting.set(id, resolve)
    worker!.postMessage({ id, job, apps })
  })
}

/** A job on a mailbox this computer has. */
async function runOn(mailbox: string, job: object): Promise<Done> {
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

type Outcome = { sent: { state: string }[]; next: number | null }
/** `inbox`: only that is fetched, and the list that's `open`, as someone is waiting for it. */
type Turn = { older: boolean; inbox: boolean; open?: string; onlySend: boolean }

/** Whether a turn does without folders other than the Inbox. */
const spares = ({ inbox, onlySend }: Turn) => inbox || onlySend

/**
 * One turn at a time for each mailbox: asked again meanwhile, one more follows,
 * for all who asked. For someone waiting for the Inbox, the one before it is cut short.
 */
const turns = new Map<
  string,
  { now: Promise<Done>; then: { ask: Turn; done: Promise<Done> } | null }
>()

function turn(mailbox: string, ask: Turn): Promise<Done> {
  const under = turns.get(mailbox)
  if (!under) {
    const now = takeTurn(mailbox, ask).finally(() => turns.delete(mailbox))
    turns.set(mailbox, { now, then: null })
    return now
  }
  if (ask.inbox) void run({ kind: 'hurry', mailbox })
  if (under.then) {
    under.then.ask.inbox = spares(under.then.ask) && spares(ask)
    under.then.ask.open = ask.open ?? under.then.ask.open
    under.then.ask.older ||= ask.older
    under.then.ask.onlySend &&= ask.onlySend
    return under.then.done
  }
  const wanted = { ...ask }
  const done = under.now.then(() => turn(mailbox, wanted))
  under.then = { ask: wanted, done }
  return done
}

async function takeTurn(mailbox: string, { onlySend, ...ask }: Turn): Promise<Done> {
  const { vault } = (await load()) ?? {}
  if (!vault) return { problem: 'Open the Email tab and unlock your messages to fetch mail here.' }
  const before = due.get(mailbox)
  const done = await runOn(mailbox, { kind: 'turn', mailbox, vault, ...ask, onlySend })
  const { sent = [], next = null } = (done.result ?? {}) as Partial<Outcome>
  // What couldn't go is tried again shortly. The vault says at each attempt which device sends.
  const wait = done.problem || sent.some(({ state }) => state === 'waiting') ? RETRY_MS : 0
  const { at = null } = before ?? {}
  const again = done.result ? next : at
  const meanwhile = due.get(mailbox)
  if (meanwhile && meanwhile !== before) {
    // The page had something new to send: this turn may not have seen it.
  } else if (again === null) due.delete(mailbox)
  else due.set(mailbox, { at: Math.max(again, Date.now() + wait), troubled: wait > 0 })
  lookAgain()
  return done
}

/* --------------------------------- Sending -------------------------------- */

/** When each mailbox next has something to send, and whether the last try went wrong. */
const due = new Map<string, { at: number; troubled: boolean }>()
const RETRY_MS = 30_000
/** Longer than this, and a computer that slept would wake up to a timer that slept too. */
const LOOK_MS = 10_000
let alarm: ReturnType<typeof setTimeout> | null = null

function lookAgain() {
  if (alarm) clearTimeout(alarm)
  alarm = null
  if (!due.size) return
  const wait = Math.min(...[...due.values()].map(({ at }) => at)) - Date.now()
  alarm = setTimeout(sendDue, Math.min(Math.max(250, wait), LOOK_MS))
}

function sendDue() {
  for (const [mailbox, { at }] of due) {
    if (at <= Date.now() && !turns.has(mailbox))
      void turn(mailbox, { older: false, inbox: false, onlySend: true })
  }
  lookAgain()
}

/** Whether anything goes within a minute, or may be just going. Not what couldn't go lately. */
const sendsSoon = () =>
  [...due.values()].some(({ at, troubled }) => !troubled && at <= Date.now() + 60_000)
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
  const look = async () => {
    const now = await load()
    if (!now?.vault) return
    for (const mailbox of Object.keys(now.mailboxes)) {
      await turn(mailbox, { older: true, inbox: false, onlySend: false })
    }
  }
  timer = setInterval(() => void look(), EVERY_MS)
  void look()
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

const isName = (value: unknown): value is string =>
  typeof value === 'string' && /^mailbox\/[\w/-]{1,100}$/.test(value)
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
      mailboxes: Object.keys(now?.mailboxes ?? {}),
      providers: Object.keys(apps),
    }
  })

  handle('useKeys', ({ account, vault }) => {
    if (!isId(account) || !text(vault)) return
    return change((now) => ({
      ...(now?.account === account ? now : fresh(account)),
      vault: JSON.parse(text(vault)!) as object,
    }))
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
    if (!kept || !isId(account) || !isName(mailbox)) throw new Error('Sign in again.')
    tickets.delete(text(ticket)!)
    return change((now) => {
      const next = now?.account === account ? now : fresh(account)
      next.mailboxes[mailbox] = kept.access
      return next
    })
  })

  handle('forget', async ({ mailbox }) => {
    if (isName(mailbox)) {
      due.delete(mailbox)
      return change((now) => {
        delete now?.mailboxes[mailbox]
        return now
      })
    }
    // Signing out of Chatter: everything goes, the copy of the vault with it.
    due.clear()
    worker?.kill()
    await change(() => null)
    await rm(VAULT_FILE(), { force: true })
  })

  const answered = ({ result, problem }: Done) => {
    if (problem) throw new Error(problem)
    return { result: JSON.stringify(result) }
  }
  handle('turn', async ({ mailbox, older, inbox, open, onlySend }) => {
    if (!isName(mailbox)) throw new Error('Which mailbox?')
    const ask = { older: older !== false, inbox: inbox === true, onlySend: onlySend === true }
    return answered(await turn(mailbox, { ...ask, open: text(open) ?? undefined }))
  })
  /** Something waits to go from a mailbox, in so many ms: this computer's clock doesn't matter. */
  handle('due', ({ mailbox, ...options }) => {
    if (!isName(mailbox)) throw new Error('Which mailbox?')
    if (options.in === null) due.delete(mailbox)
    else {
      const at = Date.now() + Math.max(0, Number(options.in) || 0)
      due.set(mailbox, { at, troubled: due.get(mailbox)?.troubled ?? false })
    }
    lookAgain()
  })
  /** Reads the provider's own vacation reply, or with `set` changes it. */
  handle('vacation', async ({ mailbox, set }) => {
    if (!isName(mailbox)) throw new Error('Which mailbox?')
    const job = { kind: 'vacation', ...(text(set) && { set: JSON.parse(text(set)!) }) }
    return answered(await runOn(mailbox, job))
  })
}
