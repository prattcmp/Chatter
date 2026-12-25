/**
 * The bridge: Proton accounts behind one IMAP and one SMTP server. The
 * same class runs inside the Chatter server (accounts per Chatter user,
 * kept in the database) and inside the desktop app (accounts on this
 * computer, kept in a file the system keychain encrypts).
 *
 * Mail apps log in with an account's address and its bridge password: a
 * random password made here, never the Proton password.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type tls from 'node:tls'
import { type AccountSecrets, type AccountState, ProtonAccount, emptyState } from './account.js'
import { type ClientOptions, ProtonClient, ProtonSignedOut } from './api.js'
import { ImapServer } from './imap_server.js'
import type { LoginResult } from './login.js'
import { BridgeSmtpServer } from './smtp.js'

export type AccountRecord = {
  id: string
  secrets: AccountSecrets
  state: AccountState
  bridgePassword: string
}

/** Where the owner keeps each account; secrets and state are saved apart. */
export interface BridgeVault {
  saveSecrets(id: string, secrets: AccountSecrets): Promise<void>
  saveState(id: string, state: AccountState): Promise<void>
  /** Proton ended the session: the account needs a new sign-in. */
  signedOut?(id: string): Promise<void>
}

export type ListenOptions = {
  host: string
  port: number
  /** Implicit TLS. */
  tls?: tls.SecureContextOptions
  startTls?: tls.SecureContextOptions
}

export type BridgeOptions = {
  vault: BridgeVault
  imap?: ListenOptions | ListenOptions[]
  smtp?: ListenOptions | ListenOptions[]
  api?: Omit<ClientOptions, 'onAuth'>
  pollMs?: number
  log?: (message: string, error?: unknown) => void
}

export type AccountStatus = {
  id: string
  email: string
  addresses: string[]
  displayName: string
  connected: boolean
  error: string | null
  messages: number
}

const isLoopback = (host: string) => /^(127\.|::1$|localhost$)/.test(host)
const digest = (value: string) => createHash('sha256').update(value).digest()

export function newBridgePassword() {
  return randomBytes(18).toString('base64url')
}

export class ProtonBridge {
  private readonly accounts = new Map<
    string,
    { account: ProtonAccount; password: Buffer; started: Promise<void> | null }
  >()
  private readonly servers: (ImapServer | BridgeSmtpServer)[] = []
  /** The ports of the first IMAP and SMTP listeners (port 0 picks a free one). */
  imapPort: number | null = null
  smtpPort: number | null = null

  constructor(private readonly options: BridgeOptions) {}

  private log(message: string, error?: unknown) {
    this.options.log?.(message, error)
  }

  /* --------------------------------- Servers ------------------------------ */

  /** Starts every IMAP and SMTP listener in the options. */
  async listen() {
    const authenticate = (username: string, password: string) =>
      this.authenticate(username, password)
    const check = (kind: string, listener: ListenOptions) => {
      if (!listener.tls && !listener.startTls && !isLoopback(listener.host)) {
        throw new Error(
          `The bridge’s ${kind} server only listens without TLS on a loopback address.`
        )
      }
    }
    for (const imap of [this.options.imap ?? []].flat()) {
      check('IMAP', imap)
      const server = new ImapServer({
        authenticate,
        tls: imap.tls,
        startTls: imap.startTls,
        allowInsecureAuth: isLoopback(imap.host),
        log: this.options.log,
      })
      const port = await server.listen(imap.port, imap.host)
      this.imapPort ??= port
      this.servers.push(server)
    }
    for (const smtp of [this.options.smtp ?? []].flat()) {
      check('SMTP', smtp)
      const server = new BridgeSmtpServer({
        authenticate,
        account: (id) => this.accounts.get(id)?.account,
        tls: smtp.tls,
        startTls: smtp.startTls,
        allowInsecureAuth: isLoopback(smtp.host),
        log: this.options.log,
      })
      const port = await server.listen(smtp.port, smtp.host)
      this.smtpPort ??= port
      this.servers.push(server)
    }
  }

  async stop() {
    await Promise.all(this.servers.map((server) => server.close()))
    this.servers.length = 0
    await Promise.all([...this.accounts.values()].map(({ account }) => account.stop()))
    this.accounts.clear()
  }

  /* -------------------------------- Accounts ------------------------------ */

  /** Starts an account that was signed in before (or just now, see fromLogin). */
  add(record: AccountRecord) {
    const { vault } = this.options
    const secrets = { ...record.secrets }
    const client = new ProtonClient(secrets.auth, {
      ...this.options.api,
      onAuth: async (auth) => {
        secrets.auth = auth
        await vault.saveSecrets(record.id, secrets)
      },
    })
    const account = new ProtonAccount(
      record.id,
      client,
      secrets,
      record.state,
      { save: (state) => vault.saveState(record.id, state) },
      { pollMs: this.options.pollMs, log: this.options.log }
    )
    const entry = {
      account,
      password: digest(record.bridgePassword),
      started: null as Promise<void> | null,
    }
    this.accounts.set(record.id, entry)
    entry.started = this.startAccount(record.id, account)
    return account
  }

  private async startAccount(id: string, account: ProtonAccount) {
    try {
      await account.start()
      account.lastError = null
    } catch (error) {
      account.lastError = error instanceof Error ? error.message : String(error)
      this.log(`Proton account ${account.email} did not start`, error)
      if (error instanceof ProtonSignedOut) {
        await this.options.vault.signedOut?.(id)
        return
      }
      // Try again in a minute (offline, Proton down).
      const retry = setTimeout(() => {
        const entry = this.accounts.get(id)
        if (entry?.account === account) entry.started = this.startAccount(id, account)
      }, 60_000)
      retry.unref?.()
    }
  }

  /** A record for an account that just signed in (login.ts). */
  static recordFromLogin(id: string, login: LoginResult): AccountRecord {
    return {
      id,
      secrets: { auth: login.client.session!, keyPass: login.keyPass },
      state: emptyState(login.userId, login.email, login.displayName),
      bridgePassword: newBridgePassword(),
    }
  }

  /** Stops an account; with `signOut`, also ends its session at Proton. */
  async remove(id: string, signOut = true) {
    const entry = this.accounts.get(id)
    if (!entry) return
    this.accounts.delete(id)
    await (signOut ? entry.account.signOut() : entry.account.stop())
  }

  account(id: string) {
    return this.accounts.get(id)?.account
  }

  /** Waits for an account's first sync (tests, and the first connection after adding). */
  async ready(id: string) {
    await this.accounts.get(id)?.started
  }

  status(id: string): AccountStatus | null {
    const entry = this.accounts.get(id)
    if (!entry) return null
    const { account } = entry
    return {
      id,
      email: account.email,
      addresses: account.state.addresses.map((a) => a.email),
      displayName: account.state.displayName,
      connected: Boolean(account.state.eventId) && !account.lastError,
      error: account.lastError,
      messages: Object.keys(account.state.messages).length,
    }
  }

  /** The account a mail app logs in to: any of its addresses, and its bridge password. */
  async authenticate(username: string, password: string) {
    const wanted = username.trim().toLowerCase()
    const given = digest(password)
    for (const { account, password: expected, started } of this.accounts.values()) {
      if (!timingSafeEqual(given, expected)) continue
      if (!account.emails.includes(wanted) && account.id !== username) continue
      await started
      return account.state.eventId ? account : null
    }
    return null
  }
}
