/**
 * Chatter for macOS, Windows and Linux: an Electron shell around the same
 * frontend as the website, bundled (`vite build --mode desktop`, into www/)
 * and served from app://chatter, as the iOS app does with Capacitor. It
 * talks to the server it was built for (CHATTER_CAPACITOR_URL).
 *
 * What only a desktop app does here:
 *
 * - The session's cookies are kept by this process, encrypted with the
 *   system's keychain, and shared by every window.
 * - Mail messages can open in real windows of their own. The page asks for
 *   one through the preload bridge (preload.ts); each message or draft gets
 *   at most one window, and can go back to the main one.
 * - Social sign-in runs in the browser (the providers refuse embedded
 *   ones), which hands the result back with a chatter:// link. It's useless
 *   without the verifier the page kept (see AppSignInService on the server).
 * - A banner says when there's a newer version to download (updates.ts).
 */
import { join, resolve, sep } from 'node:path'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import {
  appPath,
  bundledFile,
  contentSecurityPolicy,
  isExternalUrl,
  isMainPath,
  isSignInUrl,
  isWindowPath,
  LINK_SCHEME,
  ORIGIN,
  signInToken,
} from './paths'
import {
  type OAuthApps,
  finishSending,
  registerDeviceMailIpc,
  startDeviceMail,
  stopDeviceMail,
} from './device_mail'
import { registerEngineIpc, startEngineIfUsed, stopEngine } from './engine'
import { listenForEmailLink, listenForHandback, stopHandback } from './handback'
import { checkForUpdate, type Update, watchForUpdates } from './updates'

const WWW = join(__dirname, '..', 'www')
const PRELOAD = join(__dirname, 'preload.js')
const SESSION_FILE = () => join(app.getPath('userData'), 'session.bin')
/** Far more than the few cookies of a session. */
const MAX_SESSION = 100_000

/** The server this copy of the app was built for (vite.config.ts writes it). */
const built = JSON.parse(readFileSync(join(WWW, 'desktop.json'), 'utf8')) as {
  server: string
  /** How this app signs in to Gmail and Microsoft 365 itself (device_mail.ts). */
  mail?: OAuthApps
}
const { server } = built

// app://chatter behaves like an https origin (fetch, storage, BroadcastChannel).
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
])

const isMac = process.platform === 'darwin'

let mainWindow: BrowserWindow | null = null
/** Separate mail windows, by what they show ("message-12", "draft-7", ...). */
const messageWindows = new Map<string, BrowserWindow>()
let quitting = false

/* -------------------------------- Windows --------------------------------- */

function secureWebPreferences() {
  return {
    preload: PRELOAD,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webviewTag: false,
    spellcheck: true,
  }
}

/** Links open in the browser; mail windows of this app open as app windows. */
function guard(contents: WebContents) {
  contents.setWindowOpenHandler(({ url }) => {
    const path = appPath(url)
    if (path && isWindowPath(path)) openMessageWindow(path, { key: path })
    else if (!path && isExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (appPath(url) !== null) return
    event.preventDefault()
    if (isExternalUrl(url)) void shell.openExternal(url)
  })
  // Closing a window while a draft is still saving: ask, as a browser would.
  contents.on('will-prevent-unload', (event) => {
    const options = {
      type: 'question' as const,
      buttons: ['Close anyway', 'Keep open'],
      defaultId: 1,
      cancelId: 1,
      message: 'Something is still being saved.',
      detail: 'If you close now, your last changes may not be saved.',
    }
    const window = BrowserWindow.fromWebContents(contents)
    const choice = window
      ? dialog.showMessageBoxSync(window, options)
      : dialog.showMessageBoxSync(options)
    if (choice === 0) event.preventDefault()
    else quitting = false
  })
}

function createMainWindow() {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 380,
    minHeight: 480,
    title: 'Chatter',
    show: false,
    // Hidden or behind others, it still rings the calendar's alarms on time.
    webPreferences: { ...secureWebPreferences(), backgroundThrottling: false },
  })
  mainWindow = window
  guard(window.webContents)
  window.once('ready-to-show', () => window.show())
  // On a Mac, closing the window leaves the app running, so alarms still ring.
  window.on('close', (event) => {
    if (!isMac || quitting) return
    event.preventDefault()
    window.hide()
  })
  window.on('closed', () => (mainWindow = null))
  void window.loadURL(`${ORIGIN}/chats`)
  return window
}

function ensureMainWindow() {
  const window = mainWindow ?? createMainWindow()
  if (window.isMinimized()) window.restore()
  if (!window.webContents.isLoading()) window.show()
  window.focus()
  return window
}

/** Sends the main window's page something, once it's there to hear it. */
function tellMain(channel: string, value: string) {
  const { webContents } = ensureMainWindow()
  const send = () => webContents.send(channel, value)
  if (webContents.isLoading()) webContents.once('did-finish-load', send)
  else send()
}

/** Opens a message or draft in its own window, or brings its window forward. */
function openMessageWindow(path: string, options: { key: string; title?: string }) {
  const existing = messageWindows.get(options.key)
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore()
    existing.focus()
    return
  }
  // Each new one a little lower and to the right of the window it came from.
  const [x, y] = BrowserWindow.getFocusedWindow()?.getPosition() ?? []
  const window = new BrowserWindow({
    width: 820,
    height: 760,
    minWidth: 420,
    minHeight: 420,
    ...(x !== undefined && y !== undefined ? { x: x + 40, y: y + 40 } : {}),
    title: options.title || 'Chatter',
    show: false,
    webPreferences: secureWebPreferences(),
  })
  guard(window.webContents)
  messageWindows.set(options.key, window)
  window.once('ready-to-show', () => window.show())
  window.on('closed', () => messageWindows.delete(options.key))
  void window.loadURL(`${ORIGIN}${path}`)
}

/* --------------------------------- Session -------------------------------- */

/** The session's cookies as the page keeps them, or null when signed out. */
let jar: Promise<string | null> | null = null

function readJar() {
  jar ??= (async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return null
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        await readFile(SESSION_FILE())
      )
      // The keychain key was rotated or upgraded: store it again under the new
      // one, in line with the page's saves, unless one has replaced it since.
      if (shouldReEncrypt) {
        saving = saving
          .then(async () => {
            if ((await jar) === result) await writeJar(result)
          })
          .catch(() => undefined)
      }
      return result
    } catch {
      return null
    }
  })()
  return jar
}

async function writeJar(value: string) {
  await mkdir(app.getPath('userData'), { recursive: true })
  await writeFile(SESSION_FILE(), await safeStorage.encryptStringAsync(value), { mode: 0o600 })
}

async function saveJar(value: string | null) {
  jar = Promise.resolve(value)
  if (value === null) {
    await rm(SESSION_FILE(), { force: true })
    return
  }
  // Without a keychain (some Linux desktops) it's kept in memory only: sign
  // in again after quitting.
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return
  await writeJar(value)
}

/** One save at a time, so the last one asked for is the one that stays. */
let saving: Promise<unknown> = Promise.resolve()

/* --------------------------------- Updates -------------------------------- */

/** A newer version than this one, once GitHub has said there is one. */
let update: Update | null = null

function lookForUpdates() {
  // Run from the repository, its version says nothing about how new it is.
  if (!app.isPackaged) return
  const installed = { version: app.getVersion(), platform: process.platform, arch: process.arch }
  watchForUpdates(
    () => checkForUpdate((url, init) => net.fetch(url, init), installed),
    (found) => {
      update = found
      mainWindow?.webContents.send('update:changed', found)
    }
  )
}

/* ------------------------- The page's requests (IPC) ----------------------- */

/** Only this app's own pages may ask for anything, never a frame inside one. */
function fromApp(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame
  return !!frame && frame === event.sender.mainFrame && appPath(frame.url) !== null
}

function registerIpc() {
  ipcMain.handle('window:open', (event, path: unknown, options: unknown) => {
    if (!fromApp(event) || !isWindowPath(path)) return
    const { key, title } = (options ?? {}) as { key?: unknown; title?: unknown }
    openMessageWindow(path, {
      key: typeof key === 'string' && key.length < 100 ? key : path,
      title: typeof title === 'string' ? title.slice(0, 200) : undefined,
    })
  })

  ipcMain.handle('window:open-in-main', (event, path: unknown) => {
    if (fromApp(event) && isMainPath(path)) tellMain('navigate', path)
  })

  ipcMain.handle('session:read', (event) => (fromApp(event) ? readJar() : null))

  ipcMain.handle('session:save', async (event, value: unknown) => {
    if (!fromApp(event)) return
    if (value !== null && (typeof value !== 'string' || value.length > MAX_SESSION)) return
    saving = saving.then(() => saveJar(value)).catch(() => undefined)
    // The other windows are signed in (or out) with it.
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.webContents !== event.sender) window.webContents.send('session:changed', value)
    }
    await saving
  })

  ipcMain.handle('sign-in:start', async (event, url: unknown) => {
    if (!fromApp(event) || !isSignInUrl(url, server)) return false
    await shell.openExternal(url)
    return true
  })

  ipcMain.handle('update:read', (event) => (fromApp(event) ? update : null))

  registerEngineIpc(fromApp)
  registerDeviceMailIpc(fromApp)

  // A sign-in or mail account coming back from the browser, to 127.0.0.1 (handback.ts).
  ipcMain.handle('handback:listen', async (event) => {
    if (!fromApp(event)) return null
    return listenForHandback((token) => tellMain('sign-in:token', token)).catch(() => null)
  })

  // The same for emailed sign-in links, but only where chatter:// links can't
  // reach the app (below). Otherwise the link is better: it also opens an app
  // that was closed since, and does no harm on another device.
  ipcMain.handle('handback:listen-email', async (event) => {
    if (!fromApp(event) || app.isPackaged || !isMac) return null
    return listenForEmailLink((token) => tellMain('sign-in:token', token)).catch(() => null)
  })
}

/** A chatter:// link the browser opened. */
function openLink(link: string) {
  const token = signInToken(link)
  if (token) tellMain('sign-in:token', token)
  else ensureMainWindow()
}

const linkIn = (args: string[]) => args.find((arg) => arg.startsWith(`${LINK_SCHEME}://`))

/* ---------------------------------- Menu ---------------------------------- */

function buildMenu() {
  const command = (name: string) => () => tellMain('command', name)
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Email', accelerator: 'CmdOrCtrl+N', click: command('new-email') },
        { label: 'New Event', accelerator: 'CmdOrCtrl+Shift+N', click: command('new-event') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Messages', accelerator: 'CmdOrCtrl+1', click: command('tab-messages') },
        { label: 'Email', accelerator: 'CmdOrCtrl+2', click: command('tab-email') },
        { label: 'Calendar', accelerator: 'CmdOrCtrl+3', click: command('tab-calendar') },
        { type: 'separator' },
        { role: 'reload' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      role: 'windowMenu',
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/* ---------------------------------- Start --------------------------------- */

/** The bundled frontend, with the app's own pages all answered by index.html. */
async function serveBundle(request: Request) {
  const path = appPath(request.url)
  const file = path === null ? null : bundledFile(WWW, path, join)
  if (!file || !file.startsWith(WWW + sep)) return new Response('Not found', { status: 404 })
  const response = await net.fetch(pathToFileURL(file).toString())
  if (!file.endsWith('index.html')) return response
  const headers = new Headers(response.headers)
  headers.set('Content-Security-Policy', contentSecurityPolicy(server))
  return new Response(response.body, { status: response.status, headers })
}

/** What pages may ask the system for: alerts, copying, and a full-screen video. */
const PERMISSIONS = ['notifications', 'clipboard-sanitized-write', 'fullscreen']

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  /**
   * chatter:// links (emailed sign-in links, and sign-ins from builds before
   * the loopback handback, see handback.ts) open this app. An installed one
   * is registered by its installer too. Run from the repository (`pnpm
   * desktop:start`) it's Electron itself plus this app's folder, let go of
   * on quit. That works on Windows and Linux; on a Mac only an app whose
   * Info.plist declares the scheme may claim it, so there sign-ins and mail
   * accounts come back through handback.ts instead.
   */
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient(LINK_SCHEME)
  } else {
    const appFolder = [resolve(process.argv[1] ?? '.')]
    app.setAsDefaultProtocolClient(LINK_SCHEME, process.execPath, appFolder)
    app.on('quit', () =>
      app.removeAsDefaultProtocolClient(LINK_SCHEME, process.execPath, appFolder)
    )
  }

  // A link opened from the browser: on a Mac as an event, elsewhere as the
  // arguments of a second copy of the app, which quits at once.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    void app.whenReady().then(() => openLink(url))
  })
  app.on('second-instance', (_event, args) => {
    const link = linkIn(args)
    if (link) openLink(link)
    else ensureMainWindow()
  })

  void app.whenReady().then(() => {
    protocol.handle('app', serveBundle)

    const allowed = (permission: string, url: string) =>
      PERMISSIONS.includes(permission) && appPath(url) !== null
    session.defaultSession.setPermissionRequestHandler((contents, permission, callback) =>
      callback(allowed(permission, contents.getURL()))
    )
    session.defaultSession.setPermissionCheckHandler((contents, permission, origin) =>
      allowed(permission, contents?.getURL() ?? origin)
    )

    registerIpc()
    buildMenu()
    createMainWindow()
    // Mailboxes kept on this computer sync while the app runs.
    startEngineIfUsed()
    // So do Private ones.
    startDeviceMail({ server, apps: built.mail })
    lookForUpdates()
    const link = linkIn(process.argv)
    if (link) openLink(link)

    app.on('activate', () => ensureMainWindow())
  })

  app.on('before-quit', (event) => {
    // An email sent a moment ago still waits for its Undo to run out.
    const sending = finishSending()
    if (sending) {
      event.preventDefault()
      return void sending.then(() => app.quit())
    }
    stopHandback()
    stopDeviceMail()
    quitting = true
  })
  // The mail engine is let go of first (it may be writing mail to its database).
  let engineStopped = false
  app.on('will-quit', (event) => {
    if (engineStopped) return
    event.preventDefault()
    void stopEngine().finally(() => {
      engineStopped = true
      app.quit()
    })
  })
  app.on('window-all-closed', () => {
    if (!isMac) app.quit()
  })
}
