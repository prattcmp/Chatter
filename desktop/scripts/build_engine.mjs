/**
 * Builds the desktop app's mail engine into desktop/engine/: this server,
 * compiled, with its production dependencies, run by the app in local mail
 * mode for mailboxes kept on the computer (src/engine.ts, config/local_mail.ts).
 * Run by `pnpm desktop:build`; electron-builder ships the folder as a resource.
 *
 * Like a deploy (deploy/deploy.sh, release.sh), minus what the engine never
 * uses: the frontend's packages, and the builds of llama.cpp (local AI for
 * rules) for graphics cards, about 600 MB. The one that stays is this
 * platform's plain build, which uses the GPU on Apple silicon. No model is
 * shipped: people download one if they want it. Build on each OS for its own installer, as the
 * dependencies' native parts are chosen for the machine they're installed on.
 */
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const out = join(root, 'desktop', 'engine')

/**
 * Packages the engine never loads: the frontend's, and build tools (Vite is
 * only imported by the dev server).
 * The smoke test at the end boots the engine without them.
 */
const UNUSED = [
  /^vue@/,
  /^vue-router@/,
  /^vue-sonner@/,
  /^@vue\+/,
  /^@lucide\+vue@/,
  /^@capacitor\+/,
  /^@fontsource\+/,
  /^mediabunny@/,
  /^@adonisjs\+transmit-client@/,
  /^@inertiajs\+/,
  /^laravel-precognition@/,
  /^es-toolkit@/,
  /^vite@/,
  /^rolldown@/,
  /^@rolldown\+/,
  /^lightningcss/,
  /^@babel\+/,
  /^@faker-js\+/,
  /^@types\+/,
  /^typescript@/,
]

/** The one build of llama.cpp that stays. */
const LLAMA = `@node-llama-cpp+${
  {
    darwin: process.arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64',
    win32: `win-${process.arch}`,
  }[process.platform] ?? `linux-${process.arch}`
}@`

const run = (command, args, cwd = root, env = {}) =>
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true', ...env },
  })

/** Removes links left pointing at packages taken out. */
function removeBrokenLinks(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink() && !existsSync(path)) rmSync(path)
    else if (entry.isDirectory() && entry.name.startsWith('@')) {
      removeBrokenLinks(path)
      if (readdirSync(path).length === 0) rmSync(path, { recursive: true })
    }
  }
}

/** better-sqlite3 ships its C sources and every platform's binary: keep this one's. */
function trimSqlite(store) {
  for (const name of readdirSync(store).filter((n) => n.startsWith('better-sqlite3@'))) {
    const pkg = join(store, name, 'node_modules', 'better-sqlite3')
    rmSync(join(pkg, 'deps'), { recursive: true, force: true })
    rmSync(join(pkg, 'src'), { recursive: true, force: true })
    const keep = `${process.platform}-${process.arch}.node`
    for (const file of readdirSync(join(pkg, 'prebuilds'))) {
      if (file !== keep) rmSync(join(pkg, 'prebuilds', file))
    }
  }
}

/** node-llama-cpp ships llama.cpp's sources, to build it from. The engine never does. */
function trimLlama(store) {
  for (const name of readdirSync(store)) {
    if (name.startsWith('@node-llama-cpp+') && !name.startsWith(LLAMA)) {
      rmSync(join(store, name), { recursive: true, force: true })
    } else if (name.startsWith('node-llama-cpp@')) {
      const llama = join(store, name, 'node_modules', 'node-llama-cpp', 'llama')
      rmSync(join(llama, 'gitRelease.bundle'), { force: true })
    }
  }
}

/** A free port on loopback. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

/**
 * Boots the engine as the app does (Electron's own Node, local mail mode, a
 * fresh database) and asks it for the Email tab's state with its token.
 */
async function smokeTest() {
  const electron = createRequire(join(root, 'desktop', 'package.json'))('electron')
  const data = mkdtempSync(join(tmpdir(), 'chatter-engine-'))
  const port = await freePort()
  const token = randomBytes(32).toString('base64url')
  const env = {
    ELECTRON_RUN_AS_NODE: '1',
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(port),
    APP_URL: `http://127.0.0.1:${port}`,
    APP_KEY: randomBytes(32).toString('base64url'),
    LOG_LEVEL: 'warn',
    SESSION_DRIVER: 'memory',
    DB_CONNECTION: 'sqlite',
    DB_DATABASE: join(data, 'mail.sqlite3'),
    CHATTER_LOCAL_MAIL: 'true',
    LOCAL_MAIL_TOKEN: token,
    LOCAL_AI_ENABLED: 'true',
    LOCAL_AI_DOWNLOADS: 'true',
    LOCAL_AI_MODELS_PATH: join(data, 'models'),
    PROTON_BRIDGE_IMAP_PORT: String(await freePort()),
    PROTON_BRIDGE_SMTP_PORT: String(await freePort()),
  }
  try {
    run(electron, ['ace.js', 'migration:run', '--force'], out, env)
    const server = spawn(electron, ['bin/server.js'], {
      cwd: out,
      env: { ...process.env, ...env },
      stdio: 'inherit',
    })
    try {
      const base = `http://127.0.0.1:${port}`
      let healthy = false
      for (let i = 0; i < 100 && !healthy; i++) {
        await new Promise((resolve) => setTimeout(resolve, 200))
        healthy = await fetch(`${base}/health`).then(
          (r) => r.ok,
          () => false
        )
      }
      if (!healthy) throw new Error('The engine never answered /health')
      const state = await fetch(`${base}/api/mail/state`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      })
      if (!state.ok) throw new Error(`/api/mail/state answered ${state.status}`)
      const ai = await fetch(`${base}/api/mail/ai/models`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      }).then((r) => r.json())
      if (!ai.runtime || !ai.downloadsAllowed) throw new Error('Local AI does not run in it')
      const refused = await fetch(`${base}/api/mail/state`, {
        headers: { accept: 'application/json' },
      })
      if (refused.status !== 401) throw new Error(`Without the token: ${refused.status}`)
    } finally {
      // Asked to stop, then made to (as the app does on quit).
      const exited = new Promise((resolve) => server.once('exit', resolve))
      server.kill('SIGTERM')
      const timer = setTimeout(() => server.kill('SIGKILL'), 5000)
      await exited
      clearTimeout(timer)
    }
  } finally {
    rmSync(data, { recursive: true, force: true })
  }
}

function size(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat || stat.isSymbolicLink()) return 0
  if (!stat.isDirectory()) return stat.size
  return readdirSync(path).reduce((total, name) => total + size(join(path, name)), 0)
}

console.log('==> Building the server')
run('node', ['ace', 'build'])

console.log('==> Copying it to desktop/engine')
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(root, 'build'), out, {
  recursive: true,
  filter: (source) => !/[/\\](tests|tmp|\.env[^/\\]*)$/.test(source),
})
// The engine serves no pages: the frontend's files stay out.
rmSync(join(out, 'public', 'assets'), { recursive: true, force: true })
// The install needs the workspace's "catalog:" versions and its members' manifests.
cpSync(join(root, 'pnpm-workspace.yaml'), join(out, 'pnpm-workspace.yaml'))
for (const member of ['mobile', 'desktop']) {
  mkdirSync(join(out, member), { recursive: true })
  cpSync(join(root, member, 'package.json'), join(out, member, 'package.json'))
}

console.log('==> Installing its production dependencies')
run('pnpm', ['--filter', '.', 'install', '--prod', '--frozen-lockfile', '--ignore-scripts'], out)

console.log('==> Leaving out what the engine never loads')
const store = join(out, 'node_modules', '.pnpm')
for (const name of readdirSync(store)) {
  if (UNUSED.some((pattern) => pattern.test(name))) {
    rmSync(join(store, name), { recursive: true, force: true })
  }
}
trimLlama(store)
removeBrokenLinks(join(out, 'node_modules'))
for (const name of readdirSync(store)) {
  const modules = join(store, name, 'node_modules')
  if (existsSync(modules)) removeBrokenLinks(modules)
}
trimSqlite(store)
for (const member of ['mobile', 'desktop']) rmSync(join(out, member), { recursive: true })
for (const file of readdirSync(out)) if (file.endsWith('.map')) rmSync(join(out, file))

console.log('==> Smoke test: booting it as the app will')
await smokeTest()
console.log(`==> Engine ready: ${(size(out) / 1024 / 1024).toFixed(0)} MB in desktop/engine`)
