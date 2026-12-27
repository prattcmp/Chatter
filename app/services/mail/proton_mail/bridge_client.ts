/**
 * What Chatter asks of Proton Mail Bridge, and what Bridge tells it: the
 * same interface Bridge's own window uses (bridge.proto in Proton's
 * ProtonMail/proton-bridge). The numbers are that file's field numbers.
 */
import { type Fields, GrpcClient, encode } from '#services/mail/proton_mail/grpc'

export type BridgeUser = {
  id: string
  username: string
  /** Signed in at Proton. Signed out, its mail stays where it is and waits. */
  connected: boolean
  /** What mail apps sign in to Bridge with: made up by Bridge, not the Proton password. */
  password: string
  addresses: string[]
}

export type BridgePorts = { imapPort: number; smtpPort: number }

/** Where a sign-in got to. */
export type LoginEvent =
  | { kind: 'refused'; reason: LoginRefusal; said: string }
  | { kind: 'totp' }
  | { kind: 'security-key' }
  | { kind: 'mailbox-password' }
  | { kind: 'human-verification'; url: string }
  | { kind: 'already-in' }
  | { kind: 'done'; userId: string }

/** bridge.proto's LoginErrorType, in its order. */
const REFUSALS = [
  'password',
  'free-plan',
  'connection',
  'code',
  'code-abort',
  'mailbox-password',
  'mailbox-password-abort',
  'human-verification',
  'security-key',
  'security-key',
  'security-key',
] as const
export type LoginRefusal = (typeof REFUSALS)[number]

export type BridgeEvent =
  | { type: 'login'; event: LoginEvent }
  /** How far it is with bringing in someone's whole mailbox (0 to 1), and what's left in ms. Null: done. */
  | { type: 'bringing-in'; userId: string; progress: { share: number; left: number } | null }
  /** Everyone's account is loaded, after a start. */
  | { type: 'loaded' }
  /** It has nowhere safe to keep its keys. */
  | { type: 'no-keychain' }
  /** A port it wanted is taken. */
  | { type: 'port-taken' }
  /** Proton doesn't serve this version anymore. */
  | { type: 'outdated' }

export function readLogin(event: Fields): LoginEvent | null {
  const error = event.message(1)
  if (error) {
    return { kind: 'refused', reason: REFUSALS[error.number(1)] ?? 'password', said: error.text(2) }
  }
  // With an authenticator app and a security key, the app's code will do.
  if (event.message(2) || event.message(8)) return { kind: 'totp' }
  if (event.message(3)) return { kind: 'mailbox-password' }
  const finished = event.message(4)
  if (finished) return { kind: 'done', userId: finished.text(1) }
  if (event.message(5)) return { kind: 'already-in' }
  const check = event.message(6)
  if (check) return { kind: 'human-verification', url: check.text(1) }
  if (event.message(7)) return { kind: 'security-key' }
  return null
}

export function readEvent(event: Fields): BridgeEvent | null {
  const login = event.message(2)
  if (login) {
    const read = readLogin(login)
    return read && { type: 'login', event: read }
  }
  if (event.message(1)?.message(14)) return { type: 'loaded' }
  if (event.message(3)?.message(4)) return { type: 'outdated' }
  if (event.message(6)?.message(2)) return { type: 'no-keychain' }
  const user = event.message(8)
  const started = user?.message(7)
  if (started) {
    return { type: 'bringing-in', userId: started.text(1), progress: { share: 0, left: 0 } }
  }
  const going = user?.message(9)
  if (going) {
    const progress = { share: going.double(2), left: going.number(4) }
    return { type: 'bringing-in', userId: going.text(1), progress }
  }
  const finished = user?.message(8)
  if (finished) return { type: 'bringing-in', userId: finished.text(1), progress: null }
  const settings = event.message(5)?.message(1)
  if (settings && settings.number(1) <= 1) return { type: 'port-taken' }
  return null
}

/** bridge.proto's UserState: signed out, locked, connected. */
const CONNECTED = 2

function readUser(user: Fields): BridgeUser {
  return {
    id: user.text(1),
    username: user.text(2),
    connected: user.number(4) === CONNECTED,
    password: user.text(8),
    addresses: user.texts(9),
  }
}

/** Bridge wants passwords and codes in base64. */
const wrapped = (secret: string) => Buffer.from(secret, 'utf8').toString('base64')

export class BridgeClient {
  private grpc: GrpcClient

  constructor(options: { socket: string; certificate: string; token: string }) {
    this.grpc = new GrpcClient({
      socket: options.socket,
      certificate: options.certificate,
      headers: { 'server-token': options.token },
    })
  }

  close() {
    this.grpc.close()
  }

  private call(method: string, message?: Buffer) {
    return this.grpc.call(`/grpc.Bridge/${method}`, message)
  }

  /** What happens in Bridge, until it stops. When this ends from our side, Bridge quits. */
  events(onEvent: (event: BridgeEvent) => void) {
    return this.grpc.stream(
      '/grpc.Bridge/RunEventStream',
      encode({ 1: 'Chatter server' }),
      (fields) => {
        const event = readEvent(fields)
        if (event) onEvent(event)
      }
    )
  }

  async ready() {
    await this.call('GuiReady')
  }

  async quit() {
    await this.call('Quit')
  }

  /** Whoever runs the server updates Bridge, and nothing about its use goes to Proton. */
  async quietly() {
    await this.call('SetIsAutomaticUpdateOn', encode({ 1: false }))
    await this.call('SetIsTelemetryDisabled', encode({ 1: true }))
  }

  /* --------------------------------- Sign-in ------------------------------ */
  // Each returns at once; how it went comes as a login event.

  async login(username: string, password: string, checkDone = false) {
    await this.call('Login', encode({ 1: username, 2: wrapped(password), 3: checkDone }))
  }

  async login2FA(username: string, code: string) {
    await this.call('Login2FA', encode({ 1: username, 2: wrapped(code) }))
  }

  async loginMailboxPassword(username: string, password: string) {
    await this.call('Login2Passwords', encode({ 1: username, 2: wrapped(password) }))
  }

  async abortLogin(username: string) {
    await this.call('LoginAbort', encode({ 1: username }))
  }

  /* -------------------------------- Accounts ------------------------------ */

  async users() {
    const list = await this.call('GetUserList')
    return list.messages(1).map(readUser)
  }

  async user(id: string) {
    return readUser(await this.call('GetUser', encode({ 1: id })))
  }

  /** Signs it out at Proton and deletes what Bridge has of it. Others aren't touched. */
  async removeUser(id: string) {
    await this.call('RemoveUser', encode({ 1: id }))
  }

  async signOutUser(id: string) {
    await this.call('LogoutUser', encode({ 1: id }))
  }

  /* ------------------------------- Mail servers --------------------------- */

  async ports(): Promise<BridgePorts> {
    const settings = await this.call('MailServerSettings')
    return { imapPort: settings.number(1), smtpPort: settings.number(2) }
  }

  /** Encrypted from STARTTLS on, as Bridge has it from the start. */
  async setPorts({ imapPort, smtpPort }: BridgePorts) {
    await this.call('SetMailServerSettings', encode({ 1: imapPort, 2: smtpPort }))
  }

  /** Writes cert.pem and key.pem there, a moment later. */
  async exportCertificate(folder: string) {
    await this.call('ExportTLSCertificates', encode({ 1: folder }))
  }
}
