/**
 * Private mailboxes at any provider with IMAP and SMTP, on the website: the
 * page's half (website_mail.ts asks it). The work is done in a worker
 * (mail_tunnel.ts), started the first time there's any.
 *
 * The password stays in this browser. It's kept encrypted with a key that
 * comes from the person's own message keys, so it's only of use once those
 * are unlocked here, and goes when they sign out.
 */
import { concat, fromB64, fromUtf8, randomBytes, toB64, utf8 } from '@shared/e2ee/bytes'
import { aesGcmDecrypt, aesGcmEncrypt, hkdf } from '@shared/e2ee/primitives'
import type { JobResults, MailboxAccess, MailJob } from '@shared/mail/device/jobs'
import type { SealingKeys } from '@shared/mail/device/seal_message'
import { TUNNEL_PORTS } from '@shared/mail/tunnel/pipe'
import type { Asked, Told } from './mail_tunnel'

const KEPT = 'chatter:website-mail-passwords'
const IV = 12
/** Well within how long the server keeps a connection open, and the page's key. */
const SYNC_MS = 15 * 60_000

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
  return {
    account: now?.account ?? null,
    mailboxes: Object.keys(now?.mailboxes ?? {}).map(Number),
  }
}

export const hasPassword = (mailbox: number) => kept().mailboxes.includes(mailbox)

const sealingKey = (keys: SealingKeys) =>
  hkdf(keys.hashKey, new Uint8Array(0), 'chatter website mail passwords', 32)
const about = (account: number, mailbox: number) => utf8(`${account}:${mailbox}`)

export async function keep(
  keys: SealingKeys,
  account: number,
  mailbox: number,
  access: MailboxAccess
) {
  const iv = randomBytes(IV)
  const text = utf8(JSON.stringify(access))
  const sealed = await aesGcmEncrypt(sealingKey(keys), iv, text, about(account, mailbox))
  const now = read()
  const before = now?.account === account ? now.mailboxes : {}
  write({ account, mailboxes: { ...before, [mailbox]: toB64(concat(iv, sealed)) } })
}

async function accessOf(keys: SealingKeys, mailbox: number) {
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

export function forget(mailbox?: number) {
  const now = read()
  if (!now) return
  if (mailbox === undefined) {
    localStorage.removeItem(KEPT)
    worker?.terminate()
    worker = null
    for (const [id, { reject }] of asked) {
      asked.delete(id)
      reject(new Error('Signed out.'))
    }
    return
  }
  delete now.mailboxes[mailbox]
  write(now)
}

/* -------------------------------- The worker ------------------------------- */

let worker: Worker | null = null
let last = 0
type Waiting = { resolve: (told: Told) => void; reject: (error: Error) => void }
const asked = new Map<number, Waiting>()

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
  worker.addEventListener('error', () => {
    worker?.terminate()
    worker = null
    for (const [id, { reject }] of asked) {
      asked.delete(id)
      reject(new Error('This browser couldn’t start fetching mail. Reload the page.'))
    }
  })
  return worker
}

/** The page's key for the Chatter server, asked for again once it's no longer good. */
export type PageKey = { now(): Promise<string>; drop(): void }

async function run<J extends MailJob>(pageKey: PageKey, job: J): Promise<JobResults[J['kind']]> {
  const key = await pageKey.now()
  const id = ++last
  const told = await new Promise<Told>((resolve, reject) => {
    asked.set(id, { resolve, reject })
    started().postMessage({ id, job, key } satisfies Asked)
  })
  if (told.signedOut) pageKey.drop()
  if (told.problem !== undefined) throw new Error(told.problem)
  return told.result as JobResults[J['kind']]
}

/* --------------------------------- The jobs -------------------------------- */

/** What's wrong with signing in there, or null. */
export async function check(pageKey: PageKey, access: MailboxAccess) {
  const { incoming, outgoing } = access
  if (![incoming, outgoing].every(({ port }) => TUNNEL_PORTS.includes(port))) {
    return 'The website only reaches mail servers on ports 993, 465 and 587. For another port, use Chatter’s iPhone or computer app.'
  }
  const { problem } = await run(pageKey, { kind: 'check', access })
  return problem
}

export async function sync(pageKey: PageKey, keys: SealingKeys, mailbox: number, older: boolean) {
  return run(pageKey, {
    kind: 'sync',
    accountId: mailbox,
    access: await accessOf(keys, mailbox),
    publicKey: keys.publicKey,
    hashKey: toB64(keys.hashKey),
    until: Date.now() + SYNC_MS,
    older,
  })
}

export async function send(
  pageKey: PageKey,
  keys: SealingKeys,
  mailbox: number,
  mail: Pick<Extract<MailJob, { kind: 'send' }>, 'message' | 'draft' | 'sentFolder'>
) {
  return run(pageKey, { kind: 'send', access: await accessOf(keys, mailbox), ...mail })
}
