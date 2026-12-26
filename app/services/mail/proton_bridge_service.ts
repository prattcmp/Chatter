import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import config from '@adonisjs/core/services/config'
import logger from '@adonisjs/core/services/logger'
import {
  type AccountRecord,
  type ListenOptions,
  ProtonBridge,
  newBridgePassword,
} from '#proton/bridge'
import type { AccountSecrets, AccountState } from '#proton/account'
import { emptyState, withoutContent } from '#proton/account'
import { ProtonApiError } from '#proton/api'
import { type LoginStep, ProtonLogin } from '#proton/login'
import MailAccount from '#models/mail/mail_account'
import MailSeal from '#services/mail/mail_seal'
import ProtonAccountRow from '#models/mail/proton_account'

type ProtonConfig = {
  enabled: boolean
  imapPort: number
  smtpPort: number
  publicHost?: string
  publicImapPort: number
  publicSmtpPort: number
  tlsCert?: string
  tlsKey?: string
  apiUrl?: string
  appVersion?: string
}

type Pending = { userId: number; login: ProtonLogin; expires: number }

const LOOPBACK = '127.0.0.1'
const LOGIN_TTL = 10 * 60_000

/** A sign-in problem in words for the page (Proton's reasons included). */
export class ProtonLoginError extends Error {}

function plain(error: unknown) {
  if (error instanceof ProtonApiError) return error.plain
  return error instanceof Error ? error.message : 'Signing in to Proton failed.'
}

/**
 * The Proton bridge inside this server: one IMAP and one SMTP server on
 * loopback (what the Email tab connects to), and optionally public ones
 * over TLS for people's own mail apps. Accounts live in proton_accounts.
 *
 * Runs in the web process (start/proton_bridge.ts). Other processes, like
 * `node ace mail:sync`, reach it on the configured loopback ports.
 */
class ProtonBridgeService {
  private bridge: ProtonBridge | null = null
  private starting: Promise<ProtonBridge> | null = null
  private pending = new Map<string, Pending>()

  get config() {
    return config.get<ProtonConfig>('email.proton')
  }

  get enabled() {
    return this.config.enabled
  }

  get running() {
    return this.bridge !== null
  }

  /** Where the Email tab connects (this process's ports once started, else the configured ones). */
  localImap() {
    return { host: LOOPBACK, port: this.bridge?.imapPort ?? this.config.imapPort }
  }

  localSmtp() {
    return { host: LOOPBACK, port: this.bridge?.smtpPort ?? this.config.smtpPort }
  }

  /** The public listener, if this server offers one (for outside mail apps). */
  publicEndpoints() {
    const { publicHost, tlsCert, tlsKey, publicImapPort, publicSmtpPort } = this.config
    if (!publicHost || !tlsCert || !tlsKey) return null
    return { imapPort: publicImapPort, smtpPort: publicSmtpPort }
  }

  /* -------------------------------- Lifecycle ----------------------------- */

  start() {
    this.starting ??= this.boot().catch((error) => {
      this.starting = null
      throw error
    })
    return this.starting
  }

  private async boot() {
    const cfg = this.config
    const imap: ListenOptions[] = [{ host: LOOPBACK, port: cfg.imapPort }]
    const smtp: ListenOptions[] = [{ host: LOOPBACK, port: cfg.smtpPort }]
    if (cfg.publicHost && cfg.tlsCert && cfg.tlsKey) {
      const tls = { cert: readFileSync(cfg.tlsCert), key: readFileSync(cfg.tlsKey) }
      imap.push({ host: cfg.publicHost, port: cfg.publicImapPort, tls })
      smtp.push({ host: cfg.publicHost, port: cfg.publicSmtpPort, tls })
    }
    const bridge = new ProtonBridge({
      vault: {
        saveSecrets: (id, secrets) => this.saveSecrets(Number(id), secrets),
        saveState: (id, state) => this.saveState(Number(id), state),
        signedOut: (id) => this.markSignedOut(Number(id)),
      },
      imap,
      smtp,
      api: { baseUrl: cfg.apiUrl, appVersion: cfg.appVersion },
      log: (message, error) =>
        error ? logger.warn({ err: error }, message) : logger.info(message),
    })
    await bridge.listen()
    const rows = await ProtonAccountRow.query().where('signedOut', false)
    for (const row of rows) bridge.add(this.record(row))
    this.bridge = bridge
    logger.info(
      `Proton bridge listening on ${LOOPBACK}:${bridge.imapPort} (IMAP) and :${bridge.smtpPort} (SMTP)`
    )
    return bridge
  }

  async stop() {
    await this.bridge?.stop()
    this.bridge = null
    this.starting = null
  }

  private record(row: ProtonAccountRow): AccountRecord {
    return {
      id: String(row.id),
      secrets: row.secrets,
      state: row.state,
      bridgePassword: row.bridgePassword,
    }
  }

  /* ---------------------------------- Vault ------------------------------- */

  private async saveSecrets(id: number, secrets: AccountSecrets) {
    const row = await ProtonAccountRow.find(id)
    if (!row) return
    row.secrets = secrets
    await row.save()
  }

  private async saveState(id: number, state: AccountState) {
    const row = await ProtonAccountRow.find(id)
    if (!row) return
    // Whose mail is kept encrypted: nothing here says what's in it either.
    row.state = (await MailSeal.keyOf(row.userId)) ? withoutContent(state) : state
    row.email = state.primaryEmail || row.email
    await row.save()
  }

  private async markSignedOut(id: number) {
    const row = await ProtonAccountRow.find(id)
    if (!row) return
    row.signedOut = true
    await row.save()
    await MailAccount.query().where('protonAccountId', id).update({
      lastSyncError: 'Proton signed the bridge out. Sign in to Proton again in Settings → Email.',
    })
  }

  /* --------------------------------- Sign-in ------------------------------ */

  private prune() {
    const now = Date.now()
    for (const [id, entry] of this.pending) {
      if (entry.expires < now) {
        void entry.login.cancel()
        this.pending.delete(id)
      }
    }
  }

  private pendingFor(userId: number, loginId: string) {
    this.prune()
    const entry = this.pending.get(loginId)
    if (!entry || entry.userId !== userId) {
      throw new ProtonLoginError('This sign-in expired. Start again.')
    }
    return entry
  }

  /** Step one. Returns an id for the next steps and what Proton wants next. */
  async begin(userId: number, username: string, password: string) {
    const cfg = this.config
    const login = new ProtonLogin({ baseUrl: cfg.apiUrl, appVersion: cfg.appVersion })
    let step: LoginStep
    try {
      step = await login.start(username, password)
    } catch (error) {
      throw new ProtonLoginError(plain(error))
    }
    const loginId = randomBytes(16).toString('base64url')
    this.pending.set(loginId, { userId, login, expires: Date.now() + LOGIN_TTL })
    return this.after(userId, loginId, step)
  }

  /**
   * The next steps: Proton's human check (done in the browser), a 2FA code,
   * then (in two-password mode) the mailbox password.
   */
  async continue(
    userId: number,
    loginId: string,
    input: { humanVerified?: boolean; totp?: string; mailboxPassword?: string }
  ) {
    const { login } = this.pendingFor(userId, loginId)
    let step: LoginStep
    try {
      if (input.humanVerified) step = await login.humanVerified()
      else if (input.totp !== undefined) step = await login.totp(input.totp)
      else if (input.mailboxPassword !== undefined)
        step = await login.mailboxPassword(input.mailboxPassword)
      else throw new ProtonLoginError('Nothing to continue with.')
    } catch (error) {
      if (error instanceof ProtonLoginError) throw error
      throw new ProtonLoginError(plain(error))
    }
    return this.after(userId, loginId, step)
  }

  async cancel(userId: number, loginId: string) {
    const entry = this.pending.get(loginId)
    if (entry?.userId !== userId) return
    this.pending.delete(loginId)
    await entry.login.cancel()
  }

  private async after(userId: number, loginId: string, step: LoginStep) {
    const { login } = this.pending.get(loginId)!
    if (step !== 'done') return { loginId, step, verifyUrl: login.verifyUrl, account: null }
    this.pending.delete(loginId)
    const account = await this.save(userId, login)
    return { loginId, step, verifyUrl: null, account }
  }

  /** Keeps the signed-in account, starts it, and gives the Email tab a mail account for it. */
  private async save(userId: number, login: ProtonLogin) {
    const result = login.result!
    const bridge = await this.start()
    const email = result.email.toLowerCase()
    let row = await ProtonAccountRow.query().where('userId', userId).where('email', email).first()
    const secrets: AccountSecrets = { auth: result.client.session!, keyPass: result.keyPass }
    if (row) {
      // Signing in again: a fresh session; the sync state and UIDs stay.
      await bridge.remove(String(row.id), true)
      row.secrets = secrets
      row.signedOut = false
      await row.save()
    } else {
      row = await ProtonAccountRow.create({
        userId,
        email,
        secrets,
        bridgePassword: newBridgePassword(),
        state: emptyState(result.userId, email, result.displayName),
        signedOut: false,
      })
    }
    bridge.add(this.record(row))
    return this.mailAccountFor(userId, row, result.displayName)
  }

  /**
   * An account signed in on the desktop app's earlier bridge, brought into
   * its mail engine (local mail mode) as it was: its session, sync state and
   * bridge password, so mail apps set up for it keep working. Once only.
   */
  async adopt(
    userId: number,
    record: { secrets: AccountSecrets; state: AccountState; bridgePassword: string }
  ) {
    const email = record.state.primaryEmail.toLowerCase()
    const existing = await ProtonAccountRow.query()
      .where('userId', userId)
      .where('email', email)
      .first()
    if (existing) return this.mailAccountFor(userId, existing, record.state.displayName)
    const bridge = await this.start()
    const row = await ProtonAccountRow.create({
      userId,
      email,
      secrets: record.secrets,
      bridgePassword: record.bridgePassword,
      state: record.state,
      signedOut: false,
    })
    bridge.add(this.record(row))
    return this.mailAccountFor(userId, row, record.state.displayName)
  }

  /** The Email tab's mail account for a bridge account (made, or brought up to date). */
  private async mailAccountFor(userId: number, row: ProtonAccountRow, displayName: string | null) {
    const email = row.email
    const result = { displayName: displayName || null }

    const existing = await MailAccount.query()
      .where('userId', userId)
      .where('protonAccountId', row.id)
      .first()
    const account = existing ?? new MailAccount()
    const local = this.localImap()
    const localSmtp = this.localSmtp()
    if (!existing) {
      const others = await MailAccount.query().where('userId', userId).first()
      account.isDefault = !others
    }
    account.merge({
      userId,
      provider: 'proton',
      protonAccountId: row.id,
      emailAddress: email,
      displayName: account.displayName ?? result.displayName ?? null,
      imapHost: local.host,
      imapPort: local.port,
      imapSecure: false,
      imapUsername: email,
      imapPassword: row.bridgePassword,
      smtpHost: localSmtp.host,
      smtpPort: localSmtp.port,
      smtpSecure: false,
      smtpUsername: email,
      smtpPassword: row.bridgePassword,
      lastSyncError: null,
    })
    await account.save()
    return account
  }

  /** The mail account went: stop its bridge account and sign it out at Proton. */
  async removeFor(account: MailAccount) {
    if (account.provider !== 'proton' || !account.protonAccountId) return
    const id = account.protonAccountId
    const others = await MailAccount.query()
      .where('protonAccountId', id)
      .whereNot('id', account.id)
      .first()
    if (others) return
    if (this.bridge) await this.bridge.remove(String(id), true)
    await ProtonAccountRow.query().where('id', id).delete()
  }

  /** How the bridge account is doing, for Settings. */
  status(account: MailAccount) {
    if (!account.protonAccountId || !this.bridge) return null
    return this.bridge.status(String(account.protonAccountId))
  }

  /** Waits for an account's first sync (tests). */
  async ready(protonAccountId: number) {
    await this.bridge?.ready(String(protonAccountId))
  }
}

const service = new ProtonBridgeService()
export default service

// Stopped with the app: its IMAP and SMTP listeners would otherwise keep the
// process running after the web server has stopped (a deploy, or quitting the
// desktop app's mail engine, waited out the kill timeout).
app.terminating(() => service.stop())
