/**
 * What the page may ask of the desktop app, and nothing more (the page runs
 * sandboxed, without Node). Its shape is declared in frontend/shims.ts.
 */
import { contextBridge, ipcRenderer } from 'electron'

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
  onSignIn: (callback: (token: string) => void) => {
    ipcRenderer.on('sign-in:token', (_event, token: string) => callback(token))
  },

  // No `proton` here: the Proton bridge on this computer (src/proton.ts) isn't
  // offered, so the page shows no Proton option, as with older builds.
})
