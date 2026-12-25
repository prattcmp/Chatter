/**
 * Mailboxes kept on this computer: the desktop app's mail engine
 * (desktop/src/engine.ts), the Chatter server itself run on 127.0.0.1 in
 * local mail mode. The Email tab talks to it as it does to the Chatter
 * server, with its token instead of the session, and the server never hears
 * of what's here. Only in the desktop app; everywhere else nothing is local.
 *
 * Both have their own numbering, so what comes from here is told apart by
 * sign: its messages, drafts, attachments and accounts get negative ids on
 * the way in (and positive again on the way out). Labels, your own folders
 * and rules keep the Chatter server's ids: the engine has copies of them
 * (mirrorSettings in lib/sources.ts).
 */
import { desktop } from '~/lib/desktop'
import { ApiError, OfflineError } from '~/lib/http'
import { saveFile } from '~/lib/images'

/** Whether this app can keep mailboxes on the computer at all. */
export const localMailOffered = Boolean(desktop?.engine)

/** Syncing with a slow mail server can take a while. */
const REQUEST_TIMEOUT_MS = 60_000
const UPLOAD_TIMEOUT_MS = 5 * 60_000

type Info = { origin: string; token: string }

/** The engine couldn't be started or reached. */
export class LocalEngineError extends Error {}

let info: Info | null = null
let asking: Promise<Info | null> | null = null

/**
 * Where the engine is. `start: false` (the Email tab, opening) gives null
 * when nothing is kept here yet; `start: true` (adding a mailbox here)
 * starts it.
 */
async function locate(start: boolean): Promise<Info | null> {
  if (!desktop?.engine) return null
  if (info) return info
  asking ??= desktop.engine
    .info({ start })
    .then((reply) => {
      if (reply && 'error' in reply) throw new LocalEngineError(reply.error)
      info = reply
      return reply
    })
    .finally(() => (asking = null))
  return asking
}

/** Whether anything is kept on this computer (without starting the engine for nothing). */
export async function localMailInUse() {
  return Boolean(await locate(false).catch(() => null))
}

/** Starts the engine (to add a mailbox here); throws with why it can't. */
export async function startLocalMail() {
  await locate(true)
}

/* ------------------------------- Numbering -------------------------------- */

export const isLocalId = (id: number) => id < 0
/** The engine's own id for one of its things. */
export const engineId = (id: number) => -id

type Obj = Record<string, any>

const negate = (id: unknown) => (typeof id === 'number' && id > 0 ? -id : id)

function message(m: Obj): Obj {
  return {
    ...m,
    id: negate(m.id),
    ...(m.mailAccountId !== undefined && { mailAccountId: negate(m.mailAccountId) }),
    ...(m.account && { account: { ...m.account, id: negate(m.account.id) } }),
    ...(Array.isArray(m.thread) && { thread: m.thread.map(message) }),
    ...(Array.isArray(m.attachments) && {
      attachments: m.attachments.map((a: Obj) => ({ ...a, id: negate(a.id) })),
    }),
    local: true,
  }
}

const account = (a: Obj): Obj => ({ ...a, id: negate(a.id), local: true })

/** The engine's reply, numbered as the Email tab counts. */
export function fromEngine<T>(body: T): T {
  if (!body || typeof body !== 'object') return body
  const reply: Obj = { ...(body as Obj) }
  if (reply.message) reply.message = message(reply.message)
  if (Array.isArray(reply.messages)) reply.messages = reply.messages.map(message)
  if (reply.account) reply.account = account(reply.account)
  if (Array.isArray(reply.accounts)) reply.accounts = reply.accounts.map(account)
  if (reply.attachment) reply.attachment = { ...reply.attachment, id: negate(reply.attachment.id) }
  if (Array.isArray(reply.ids)) reply.ids = reply.ids.map(negate)
  if (reply.mail && Array.isArray(reply.mail.accounts)) {
    reply.mail = { ...reply.mail, accounts: reply.mail.accounts.map(account) }
  }
  return reply as T
}

/** A request body, numbered as the engine counts. */
function toEngine(body: unknown): unknown {
  if (!body || typeof body !== 'object' || body instanceof FormData) return body
  const out: Obj = { ...(body as Obj) }
  for (const key of ['from', 'replyTo']) {
    if (typeof out[key] === 'number' && out[key] < 0) out[key] = -out[key]
  }
  if (Array.isArray(out.ids)) out.ids = out.ids.map((id: number) => (id < 0 ? -id : id))
  return out
}

/* -------------------------------- Requests -------------------------------- */

async function send(target: Info, method: string, path: string, body: unknown, timeoutMs: number) {
  const files = body instanceof FormData
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${target.token}`,
  }
  if (body !== undefined && !files) headers['Content-Type'] = 'application/json'
  return fetch(`${target.origin}${path}`, {
    method,
    headers,
    credentials: 'omit',
    body: files ? (body as FormData) : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
}

/**
 * A request to the engine. If it restarted (a new port and token), the
 * engine is looked up again and the request made once more.
 */
async function reach(method: string, path: string, body: unknown, timeoutMs: number) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const target = await locate(attempt > 0).catch((error) => {
      throw error instanceof LocalEngineError ? error : new OfflineError()
    })
    if (!target) throw new LocalEngineError('Nothing is kept on this computer yet.')
    const response = await send(target, method, path, body, timeoutMs).catch(() => null)
    if (response && response.status !== 401) return response
    info = null
  }
  throw new LocalEngineError('The mail engine on this computer isn’t answering. Try again.')
}

/** The engine's JSON reply, numbered as the Email tab counts. */
export async function localRequest<T = any>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS
): Promise<T> {
  const response = await reach(method, path, toEngine(body), timeoutMs)
  const text = await response.text().catch(() => '')
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!response.ok) throw new ApiError(response.status, parsed)
  return fromEngine(parsed as T)
}

export const local = {
  get: <T = any>(path: string) => localRequest<T>('GET', path),
  post: <T = any>(path: string, body?: unknown) => localRequest<T>('POST', path, body ?? {}),
  put: <T = any>(path: string, body?: unknown) => localRequest<T>('PUT', path, body ?? {}),
  patch: <T = any>(path: string, body?: unknown) => localRequest<T>('PATCH', path, body ?? {}),
  delete: <T = any>(path: string) => localRequest<T>('DELETE', path),
}

/** A file from the engine (an attachment, a message's .eml). */
export async function fetchLocalFile(path: string) {
  const response = await reach('GET', path, undefined, UPLOAD_TIMEOUT_MS)
  if (!response.ok) throw new ApiError(response.status, null)
  return response.blob()
}

export async function downloadLocal(path: string, filename: string) {
  const blob = await fetchLocalFile(path)
  await saveFile(new File([blob], filename, { type: blob.type || 'application/octet-stream' }))
}
