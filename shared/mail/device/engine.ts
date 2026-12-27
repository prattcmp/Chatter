/**
 * An app's mail engine, apart from its page: does jobs (jobs.ts) with this
 * device's own copy of the vault, which it keeps open. In the desktop app it's
 * a process of its own, in the iPhone app a script that also runs while the
 * app is closed. The page has a copy too, and hears of the changes from the
 * Chatter server, like any other device.
 */
import { mergeRecords } from '../private/records.js'
import { type Log, LogStore } from '../vault/log_store.js'
import { type MailVaultKeysText, keysFromText } from '../vault/seal.js'
import { type Anonymous, MailVault } from '../vault/vault.js'
import type { Host } from './host.js'
import { type JobResults, type MailJob, runMailJob } from './jobs.js'
import type { OAuthApps } from './oauth.js'

/** The Chatter server said no. */
export class ChatterError extends Error {
  name = 'ChatterError'
  status: number
  body: { error?: string }

  constructor(status: number, body: { error?: string }) {
    super(body.error ?? `Chatter answered ${status}`)
    this.status = status
    this.body = body
  }
}

/** One request to POST /m/<operation>, with nothing that says who's asking. Rejects when nothing answers. */
export type Post = (operation: string, body: string) => Promise<{ status: number; body: string }>

export const anonymousOver =
  (post: Post): Anonymous =>
  async <T>(operation: string, body: object) => {
    const reply = await post(operation, JSON.stringify(body)).catch(() => {
      throw new Error('Chatter didn’t answer. Try again in a moment.')
    })
    let answer: unknown = null
    try {
      answer = JSON.parse(reply.body)
    } catch {
      // A page from something in between: its status says enough.
    }
    if (reply.status < 200 || reply.status > 299 || !answer) {
      throw new ChatterError(reply.status, (answer ?? {}) as { error?: string })
    }
    return answer as T
  }

export class Engine {
  private readonly host: Host
  private readonly post: Post
  private readonly log: Log
  private open: { id: string; vault: Promise<MailVault> } | null = null

  constructor(host: Host, post: Post, log: Log) {
    this.host = host
    this.post = post
    this.log = log
  }

  private vault = (text: MailVaultKeysText) => {
    if (this.open?.id !== text.id) {
      const keys = keysFromText(text)
      const store = new LogStore(keys, this.log)
      const vault = MailVault.open(keys, store, anonymousOver(this.post), mergeRecords)
      const open = { id: text.id, vault }
      this.open = open
      vault.catch(() => {
        if (this.open === open) this.open = null
      })
    }
    return this.open!.vault
  }

  run<J extends MailJob>(
    apps: OAuthApps,
    job: J
  ): Promise<{ result: JobResults[J['kind']]; refreshToken: string | null }> {
    return runMailJob(this.host, this.vault, apps, job)
  }
}
