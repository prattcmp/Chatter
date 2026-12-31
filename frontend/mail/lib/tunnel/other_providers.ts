/**
 * Private mailboxes at any provider with IMAP and SMTP, on the website: the
 * page's half (website_mail.ts asks it). The page does the same jobs as the
 * apps' engines (shared/mail/device/jobs.ts), over connections that a worker
 * keeps (mail_tunnel.ts), started the first time there's any.
 *
 * The password stays in this browser. It's kept encrypted with a key that
 * comes from the person's own message keys, so it's only of use once those
 * are unlocked here, and goes when they sign out.
 */
import { concat, fromB64, fromUtf8, randomBytes, toB64, utf8 } from '@shared/e2ee/bytes'
import { aesGcmDecrypt, aesGcmEncrypt, hkdf } from '@shared/e2ee/primitives'
import { type Host, MailServerError, type Socket } from '@shared/mail/device/host'
import { type JobResults, type MailboxAccess, runMailJob } from '@shared/mail/device/jobs'
import { type MailVaultKeys, keysToText } from '@shared/mail/vault/seal'
import type { MailVault } from '@shared/mail/vault/vault'
import { TUNNEL_PORTS } from '@shared/mail/tunnel/pipe'
import { authHeaders } from '~/lib/http'
import type { Asked, Step, Told } from './mail_tunnel'

const KEPT = 'chatter:website-mail-passwords'
const IV = 12
/** Well within how long the server keeps a connection open. */
const TURN_MS = 15 * 60_000

type Kept = { account: number; mailboxes: Record<string, string> }

function read(): Kept | null {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Kept | null
  } catch {
    return null
  }
}

const write = (now: Kept) => localStorage.setItem(KEPT, JSON.stringify(now))

/** Whose mailboxes this browser has a password for, and which. */
export function kept() {
  const now = read()
  return { account: now?.account ?? null, mailboxes: Object.keys(now?.mailboxes ?? {}) }
}

export const hasPassword = (mailbox: string) => kept().mailboxes.includes(mailbox)

const sealingKey = (keys: MailVaultKeys) =>
  hkdf(keys.seal, new Uint8Array(0), 'chatter website mail passwords', 32)
const about = (account: number, mailbox: string) => utf8(`${account}:${mailbox}`)

export async function keep(
  keys: MailVaultKeys,
  account: number,
  mailbox: string,
  access: MailboxAccess
) {
  const iv = randomBytes(IV)
  const text = utf8(JSON.stringify(access))
  const sealed = await aesGcmEncrypt(sealingKey(keys), iv, text, about(account, mailbox))
  const now = read()
  const before = now?.account === account ? now.mailboxes : {}
  write({ account, mailboxes: { ...before, [mailbox]: toB64(concat(iv, sealed)) } })
}

async function accessOf(keys: MailVaultKeys, mailbox: string) {
  const now = read()
  const sealed = now?.mailboxes[mailbox]
  if (!now || !sealed) throw new Error('This browser isn’t signed in to that mailbox.')
  const bytes = fromB64(sealed)
  try {
    const [iv, rest] = [bytes.subarray(0, IV), bytes.subarray(IV)]
    const text = await aesGcmDecrypt(sealingKey(keys), iv, rest, about(now.account, mailbox))
    return JSON.parse(fromUtf8(text)) as MailboxAccess
  } catch {
    // Kept under message keys this person doesn't have anymore.
    forget(mailbox)
    throw new Error('Sign in to that mailbox again in Settings → Email → Accounts.')
  }
}

export function forget(mailbox?: string) {
  const now = read()
  if (mailbox === undefined) {
    localStorage.removeItem(KEPT)
    stop('Signed out.')
  } else if (now) {
    delete now.mailboxes[mailbox]
    write(now)
  }
}

/* -------------------------------- The worker ------------------------------- */

let worker: Worker | null = null
let last = 0
type Waiting = { resolve: (told: Told) => void; reject: (error: Error) => void }
const asked = new Map<number, Waiting>()

function stop(why: string) {
  worker?.terminate()
  worker = null
  for (const [id, { reject }] of asked) {
    asked.delete(id)
    reject(new Error(why))
  }
}

function started() {
  if (worker) return worker
  worker = new Worker(new URL('./mail_tunnel.ts', import.meta.url), {
    type: 'module',
    name: 'mail_tunnel',
  })
  worker.addEventListener('message', ({ data }: MessageEvent<Told>) => {
    asked.get(data.id)?.resolve(data)
    asked.delete(data.id)
  })
  worker.addEventListener('error', () =>
    stop('This browser couldn’t start fetching mail. Reload the page.')
  )
  return worker
}

async function step(socket: number, what: Step) {
  const id = ++last
  const { bytes, failed } = await new Promise<Told>((resolve, reject) => {
    asked.set(id, { resolve, reject })
    started().postMessage({ ...what, id, socket } satisfies Asked)
  })
  if (failed?.kind) throw new MailServerError(failed.kind)
  if (failed) throw new Error(failed.message)
  return bytes
}

async function connect(endpoint: Parameters<Host['connect']>[0], timeoutMs: number) {
  const socket = ++last
  // The server passes bytes along only for someone signed in.
  await step(socket, { do: 'connect', endpoint, timeoutMs, headers: await authHeaders() })
  return {
    read: async (timeout) => (await step(socket, { do: 'read', timeoutMs: timeout })) ?? null,
    write: async (bytes) => void (await step(socket, { do: 'write', bytes })),
    startTls: async () => void (await step(socket, { do: 'startTls' })),
    close: () => void step(socket, { do: 'close' }).catch(() => undefined),
  } satisfies Socket
}

/** Only for mail servers: Gmail's and Microsoft's services are asked by website_mail.ts itself. */
const hostWith = (decode: Host['decode']) => ({ connect, decode }) as Host

/* --------------------------------- The jobs -------------------------------- */

/** What's wrong with signing in there, or null. */
export async function check(decode: Host['decode'], access: MailboxAccess) {
  const { incoming, outgoing } = access
  if (![incoming, outgoing].every(({ port }) => TUNNEL_PORTS.includes(port))) {
    return 'The website only reaches mail servers on ports 993, 465 and 587. For another port, use Chatter’s iPhone or computer app.'
  }
  const none = () => Promise.reject(new Error('Nothing to open'))
  const { result } = await runMailJob(hostWith(decode), none, {}, { kind: 'check', access })
  return result.problem
}

/** The same turn at a mailbox as an app's, with this page's copy of the vault. */
export async function turn(
  decode: Host['decode'],
  { keys, vault }: { keys: MailVaultKeys; vault: MailVault },
  mailbox: string,
  options: { older: boolean; inbox: boolean; open?: string; onlySend: boolean }
): Promise<JobResults['turn']> {
  const access = await accessOf(keys, mailbox)
  const { result } = await runMailJob(
    hostWith(decode),
    async () => vault,
    {},
    {
      ...{ kind: 'turn', mailbox, access, vault: keysToText(keys), ...options },
      until: Date.now() + TURN_MS,
    }
  )
  return result
}
