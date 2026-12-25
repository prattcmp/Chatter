/**
 * The Proton bridge on this computer: Proton Mail accounts served over IMAP
 * and SMTP on 127.0.0.1, for the mail apps here (Apple Mail, Thunderbird,
 * Outlook). Same core as the server's (proton/, bundled into
 * dist/proton_bridge.cjs); nothing here goes through the Chatter server.
 *
 * Accounts live in one file, encrypted with the system's keychain
 * (safeStorage): each account's Proton session and key passphrase, its
 * bridge password and sync state. Proton passwords are only used to sign
 * in and are never kept.
 */
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { app, ipcMain, safeStorage, type IpcMainInvokeEvent } from 'electron'

/* --------------------- The bundled core (proton/*.ts) --------------------- */

type Secrets = { auth: unknown; keyPass: string }
type State = { primaryEmail: string; [key: string]: unknown }
type AccountRecord = { id: string; secrets: Secrets; state: State; bridgePassword: string }
type Step = 'human-verification' | 'totp' | 'mailbox-password' | 'done'

type Bridge = {
  imapPort: number | null
  smtpPort: number | null
  listen(): Promise<void>
  stop(): Promise<void>
  add(record: AccountRecord): unknown
  remove(id: string, signOut?: boolean): Promise<void>
  status(id: string): {
    email: string
    addresses: string[]
    displayName: string
    connected: boolean
    error: string | null
    messages: number
  } | null
}

type Login = {
  start(username: string, password: string): Promise<Step>
  humanVerified(): Promise<Step>
  verifyUrl: string | null
  totp(code: string): Promise<Step>
  mailboxPassword(password: string): Promise<Step>
  cancel(): Promise<void>
  result: {
    client: { session: unknown }
    keyPass: string
    userId: string
    email: string
    displayName: string
  } | null
}

type Core = {
  ProtonBridge: new (options: unknown) => Bridge
  ProtonLogin: new (options?: unknown) => Login
  emptyState(userId: string, email: string, displayName?: string): State
  newBridgePassword(): string
  ProtonApiError: new (...args: never[]) => Error & { plain: string }
}

const loadCore = () => require(join(__dirname, 'proton_bridge.cjs')) as Core

/* --------------------------------- Vault ---------------------------------- */

const VAULT_FILE = () => join(app.getPath('userData'), 'proton-bridge.bin')
const PORTS = [
  { imap: 1143, smtp: 1025 },
  // Proton's own Bridge may have the usual ports.
  { imap: 11143, smtp: 11025 },
]

let records = new Map<string, AccountRecord>()
let writing: Promise<void> = Promise.resolve()

async function readVault() {
  if (!safeStorage.isEncryptionAvailable()) return
  try {
    const data = JSON.parse(
      safeStorage.decryptString(await readFile(VAULT_FILE()))
    ) as AccountRecord[]
    records = new Map(data.map((r) => [r.id, r]))
  } catch {
    records = new Map()
  }
}

/** Writes the whole vault, one write at a time, atomically. */
function writeVault() {
  writing = writing
    .then(async () => {
      if (!safeStorage.isEncryptionAvailable()) return
      const file = VAULT_FILE()
      const encrypted = safeStorage.encryptString(JSON.stringify([...records.values()]))
      await writeFile(`${file}.tmp`, encrypted, { mode: 0o600 })
      await rename(`${file}.tmp`, file)
    })
    .catch((error) => console.warn('Saving the Proton bridge failed', error))
  return writing
}

/* --------------------------------- Bridge --------------------------------- */

let core: Core | null = null
let bridge: Bridge | null = null
let starting: Promise<Bridge> | null = null
const logins = new Map<string, Login>()

async function startBridge() {
  core ??= loadCore()
  await readVault()
  for (const ports of PORTS) {
    const candidate = new core.ProtonBridge({
      vault: {
        saveSecrets: async (id: string, secrets: Secrets) => {
          const record = records.get(id)
          if (record) record.secrets = secrets
          await writeVault()
        },
        saveState: async (id: string, state: State) => {
          const record = records.get(id)
          if (record) record.state = state
          await writeVault()
        },
      },
      imap: { host: '127.0.0.1', port: ports.imap },
      smtp: { host: '127.0.0.1', port: ports.smtp },
      log: (message: string, error?: unknown) => console.info(message, error ?? ''),
    })
    try {
      await candidate.listen()
    } catch (error) {
      await candidate.stop().catch(() => undefined)
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') continue
      throw error
    }
    for (const record of records.values()) candidate.add(record)
    bridge = candidate
    return candidate
  }
  throw new Error('The ports for the Proton bridge are all in use.')
}

function ensureBridge() {
  starting ??= startBridge().catch((error) => {
    starting = null
    throw error
  })
  return starting
}

function plain(error: unknown) {
  if (core && error instanceof core.ProtonApiError) return error.plain
  return error instanceof Error ? error.message : 'Signing in to Proton failed.'
}

/** What Settings shows: the ports, and each account with its bridge password. */
async function status() {
  const running = await ensureBridge()
  return {
    imap: { host: '127.0.0.1', port: running.imapPort, security: 'None (this computer only)' },
    smtp: { host: '127.0.0.1', port: running.smtpPort, security: 'None (this computer only)' },
    accounts: [...records.values()].map((record) => {
      const live = running.status(record.id)
      return {
        id: record.id,
        email: live?.email ?? record.state.primaryEmail,
        addresses: live?.addresses ?? [],
        connected: live?.connected ?? false,
        error: live?.error ?? null,
        messages: live?.messages ?? 0,
        password: record.bridgePassword,
      }
    }),
  }
}

async function finish(login: Login) {
  const running = await ensureBridge()
  const result = login.result!
  const existing = [...records.values()].find(
    (r) => r.state.primaryEmail.toLowerCase() === result.email.toLowerCase()
  )
  if (existing) await running.remove(existing.id, true)
  const record: AccountRecord = {
    id: existing?.id ?? randomBytes(8).toString('hex'),
    secrets: { auth: result.client.session, keyPass: result.keyPass },
    state: existing?.state ?? core!.emptyState(result.userId, result.email, result.displayName),
    bridgePassword: existing?.bridgePassword ?? core!.newBridgePassword(),
  }
  records.set(record.id, record)
  await writeVault()
  running.add(record)
}

async function step(loginId: string, login: Login, next: Promise<Step>) {
  try {
    const result = await next
    if (result === 'done') {
      logins.delete(loginId)
      await finish(login)
      return { loginId: null, step: result, verifyUrl: null, error: null }
    }
    return { loginId, step: result, verifyUrl: login.verifyUrl, error: null }
  } catch (error) {
    return { loginId, step: null, verifyUrl: null, error: plain(error) }
  }
}

/* ----------------------------------- IPC ---------------------------------- */

const text = (value: unknown, max = 1000) =>
  typeof value === 'string' && value.length <= max ? value : ''

/** The page's requests, from the app's own pages only (see fromApp in main.ts). */
export function registerProtonIpc(fromApp: (event: IpcMainInvokeEvent) => boolean) {
  ipcMain.handle('proton:status', async (event) => {
    if (!fromApp(event)) return null
    try {
      return await status()
    } catch (error) {
      return { error: (error as Error).message }
    }
  })

  ipcMain.handle('proton:login', async (event, username: unknown, password: unknown) => {
    if (!fromApp(event)) return null
    core ??= loadCore()
    const login = new core.ProtonLogin({})
    const loginId = randomBytes(12).toString('hex')
    logins.set(loginId, login)
    return step(loginId, login, login.start(text(username, 254), text(password)))
  })

  ipcMain.handle('proton:continue', async (event, loginId: unknown, input: unknown) => {
    if (!fromApp(event)) return null
    const login = logins.get(text(loginId, 100))
    if (!login)
      return {
        loginId: null,
        step: null,
        verifyUrl: null,
        error: 'This sign-in expired. Start again.',
      }
    const { humanVerified, totp, mailboxPassword } = (input ?? {}) as {
      humanVerified?: unknown
      totp?: unknown
      mailboxPassword?: unknown
    }
    const next =
      humanVerified === true
        ? login.humanVerified()
        : totp !== undefined
          ? login.totp(text(totp, 20))
          : login.mailboxPassword(text(mailboxPassword))
    return step(text(loginId, 100), login, next)
  })

  ipcMain.handle('proton:cancel', async (event, loginId: unknown) => {
    if (!fromApp(event)) return
    const login = logins.get(text(loginId, 100))
    logins.delete(text(loginId, 100))
    await login?.cancel()
  })

  ipcMain.handle('proton:remove', async (event, id: unknown) => {
    if (!fromApp(event) || !records.has(text(id, 100))) return
    const running = await ensureBridge()
    await running.remove(text(id, 100), true)
    records.delete(text(id, 100))
    await writeVault()
  })
}

/** Starts the bridge if there are accounts already (so mail apps work without opening Settings). */
export async function startProtonBridgeIfUsed() {
  await readVault()
  if (records.size)
    await ensureBridge().catch((error) => console.warn('Proton bridge did not start', error))
}

export async function stopProtonBridge() {
  await bridge?.stop()
  await writing
}
