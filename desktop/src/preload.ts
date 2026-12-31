/**
 * What the page may ask of the desktop app, and nothing more (the page runs
 * sandboxed, without Node). Its shape is declared in frontend/shims.ts.
 */
import { contextBridge, ipcRenderer } from 'electron'

/**
 * A sign-in link can be what launched the app, and its token then arrives
 * before the page listens (it does once its first page is up): kept until then.
 */
let onSignIn: ((token: string) => void) | null = null
let earlyToken: string | null = null
ipcRenderer.on('sign-in:token', (_event, token: string) => {
  if (onSignIn) onSignIn(token)
  else earlyToken = token
})

contextBridge.exposeInMainWorld('chatterDesktop', {
  platform: process.platform,

  /** A mail message or draft in a window of its own (or its window, brought forward). */
  openWindow: (path: string, options: { key: string; title?: string }) =>
    ipcRenderer.invoke('window:open', path, options),

  /** Shows a mail page in the main window. */
  openInMain: (path: string) => ipcRenderer.invoke('window:open-in-main', path),

  onNavigate: (callback: (path: string) => void) => {
    ipcRenderer.on('navigate', (_event, path: string) => callback(path))
  },

  /** A menu command, by name. */
  onCommand: (callback: (command: string) => void) => {
    ipcRenderer.on('command', (_event, command: string) => callback(command))
  },

  /** The session's cookies (frontend/lib/session_jar.ts), shared by every window. */
  readSession: () => ipcRenderer.invoke('session:read'),
  saveSession: (jar: string | null) => ipcRenderer.invoke('session:save', jar),
  onSessionChanged: (callback: (jar: string | null) => void) => {
    ipcRenderer.on('session:changed', (_event, jar: string | null) => callback(jar))
  },

  /** Opens a social sign-in in the browser; its token comes back through onSignIn. */
  startSignIn: (url: string) => ipcRenderer.invoke('sign-in:start', url),
  /** A one-time listener on 127.0.0.1 for a token coming back from the browser (src/handback.ts): its port. */
  listenForHandback: () => ipcRenderer.invoke('handback:listen'),
  /** The port for emailed sign-in links, or null when chatter:// links reach this app. */
  listenForEmailLink: () => ipcRenderer.invoke('handback:listen-email'),
  onSignIn: (callback: (token: string) => void) => {
    onSignIn = callback
    if (earlyToken) callback(earlyToken)
    earlyToken = null
  },

  /** A newer version of the app (src/updates.ts), or null: now, and whenever that changes. */
  onUpdate: (callback: (update: { version: string; url: string } | null) => void) => {
    ipcRenderer.on('update:changed', (_event, update) => callback(update))
    void ipcRenderer.invoke('update:read').then(callback)
  },

  /**
   * The mail engine for mailboxes kept on this computer (src/engine.ts):
   * where it is and its token. `start: true` starts it if need be.
   */
  engine: {
    info: (options: { start: boolean }) => ipcRenderer.invoke('engine:info', options),
  },

  /**
   * Private mailboxes, which this computer fetches and sends from itself (src/device_mail.ts).
   * As the iPhone's MailEngine plugin (frontend/mail/lib/device_mail.ts).
   */
  deviceMail: Object.fromEntries(
    ['status', 'useKeys', 'signIn', 'keep', 'forget', 'turn', 'due', 'vacation'].map((name) => [
      name,
      (options?: unknown) => ipcRenderer.invoke(`device-mail:${name}`, options),
    ])
  ),
})
