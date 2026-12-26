/**
 * Fetches and sends mail for the desktop app, in a process of its own
 * (src/device_mail.ts starts it), so a large mailbox doesn't slow the windows
 * down. The same code as the iPhone's (shared/mail/device), on Node.
 *
 * It's told everything with each job and stores nothing.
 */
import type { Chatter } from '../../shared/mail/device/courier_api.js'
import { type MailJob, runMailJob } from '../../shared/mail/device/jobs.js'
import { nodeHost } from '../../shared/mail/device/node_host.js'
import type { OAuthApps } from '../../shared/mail/device/oauth.js'

type Asked = {
  id: number
  job: MailJob
  apps: OAuthApps
  /** The Chatter server, and this app's key for bringing mail in. */
  server: string
  key: string | null
}

const parent = (process as unknown as { parentPort: ParentPort }).parentPort
type ParentPort = {
  on(event: 'message', listener: (event: { data: Asked }) => void): void
  postMessage(value: unknown): void
}

function chatterAt(server: string, key: string | null): Chatter {
  const send = async (method: string, path: string, body: BodyInit | null, type?: string) => {
    if (!key) throw new Error('Sign in to Chatter with “Keep me signed in” to fetch mail here.')
    let response: Response
    try {
      response = await fetch(server + path, {
        method,
        body,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: 'application/json',
          ...(type && { 'Content-Type': type }),
        },
        // The key only ever goes to the server it's for.
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
      })
    } catch {
      throw new Error('Chatter didn’t answer. Try again in a moment.')
    }
    return { status: response.status, body: (await response.json().catch(() => null)) as unknown }
  }
  return {
    request: (method, path, body) =>
      send(method, path, body === undefined ? null : JSON.stringify(body), 'application/json'),
    upload: (path, bytes) => {
      const form = new FormData()
      form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'file')
      return send('POST', path, form)
    },
  }
}

const host = nodeHost({
  // Test servers have a certificate of their own (never set in the app people install).
  ca: process.env.CHATTER_TEST_CA ? Buffer.from(process.env.CHATTER_TEST_CA, 'base64') : undefined,
})

parent.on('message', ({ data: { id, job, apps, server, key } }) => {
  runMailJob(host, chatterAt(server, key), apps, job).then(
    (done) => parent.postMessage({ id, ...done }),
    (error: Error) => parent.postMessage({ id, problem: error.message })
  )
})
