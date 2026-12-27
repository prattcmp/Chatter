/**
 * Fetches and sends mail for the desktop app, in a process of its own
 * (src/device_mail.ts starts it), so a large mailbox doesn't slow the windows
 * down. The same code as the iPhone's (shared/mail/device), on Node.
 *
 * It keeps this computer's copy of the vault, sealed, in the file it's given.
 * Sign-ins and keys come with each job, and it writes them nowhere.
 */
import { Engine } from '../../shared/mail/device/engine.js'
import type { MailJob } from '../../shared/mail/device/jobs.js'
import { nodeHost } from '../../shared/mail/device/node_host.js'
import type { OAuthApps } from '../../shared/mail/device/oauth.js'
import { FileLog } from '../../shared/mail/vault/log_store.js'
import { logFile } from './log_file.js'

type Asked = { id: number; job: MailJob; apps: OAuthApps }

const parent = (process as unknown as { parentPort: ParentPort }).parentPort
type ParentPort = {
  on(event: 'message', listener: (event: { data: Asked }) => void): void
  postMessage(value: unknown): void
}

const { CHATTER_SERVER: server, CHATTER_VAULT_FILE: file, CHATTER_TEST_CA: ca } = process.env

const host = nodeHost({
  // Test servers have a certificate of their own (never set in the app people install).
  ca: ca ? Buffer.from(ca, 'base64') : undefined,
})

/** Nothing here says who's asking: no cookies, no key. */
async function post(operation: string, body: string) {
  const response = await fetch(`${server}/m/${operation}`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(120_000),
  })
  return { status: response.status, body: await response.text() }
}

const engine = new Engine(host, post, new FileLog(logFile(file!)))

parent.on('message', ({ data: { id, job, apps } }) => {
  engine.run(apps, job).then(
    (done) => parent.postMessage({ id, ...done }),
    (error: Error) => parent.postMessage({ id, problem: error.message })
  )
})
