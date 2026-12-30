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
 *
 * Its node_modules is flat, with no links, unlike the repository's: Windows
 * installers can't hold links, and pack a copy of what each one points at,
 * which leaves packages that must be shared in several copies.
 */
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkEngine } from './check_engine.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const out = join(root, 'desktop', 'engine')

/**
 * Packages the engine never loads: the frontend's, and build tools (Vite is
 * only imported by the dev server).
 * The smoke test at the end boots the engine without them.
 */
const UNUSED = [
  /^vue$/,
  /^vue-router$/,
  /^vue-sonner$/,
  /^@vue\//,
  /^@lucide\/vue$/,
  /^@capacitor\//,
  /^@fontsource\//,
  /^mediabunny$/,
  /^@adonisjs\/transmit-client$/,
  /^@inertiajs\//,
  /^laravel-precognition$/,
  /^es-toolkit$/,
  /^vite$/,
  /^rolldown$/,
  /^@rolldown\//,
  /^lightningcss/,
  /^@babel\//,
  /^@faker-js\//,
  /^@types\//,
  /^typescript$/,
]

/** The one build of llama.cpp that stays. */
const LLAMA = `@node-llama-cpp/${
  {
    darwin: process.arch === 'arm64' ? 'mac-arm64-metal' : 'mac-x64',
    win32: `win-${process.arch}`,
  }[process.platform] ?? `linux-${process.arch}`
}`

const run = (command, args, cwd = root, options = {}) =>
  execFileSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true' },
    ...options,
  })

/** Every package in a node_modules folder, those nested in others too. */
function packages(modules) {
  return readdirSync(modules, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .flatMap(({ name }) =>
      name.startsWith('@') ? readdirSync(join(modules, name)).map((n) => `${name}/${n}`) : [name]
    )
    .flatMap((name) => {
      const path = join(modules, name)
      const nested = join(path, 'node_modules')
      return [{ name, path }, ...(existsSync(nested) ? packages(nested) : [])]
    })
}

/** better-sqlite3 ships its C sources and every platform's binary: keep this one's. */
function trimSqlite(path) {
  rmSync(join(path, 'deps'), { recursive: true, force: true })
  rmSync(join(path, 'src'), { recursive: true, force: true })
  const keep = `${process.platform}-${process.arch}.node`
  for (const file of readdirSync(join(path, 'prebuilds'))) {
    if (file !== keep) rmSync(join(path, 'prebuilds', file))
  }
}

/** Takes out what the engine never loads, and pnpm's own files. */
function trim(modules) {
  for (const { name, path } of packages(modules)) {
    // Went with the package it was nested in.
    if (!existsSync(path)) continue
    const otherLlama = name.startsWith('@node-llama-cpp/') && name !== LLAMA
    if (otherLlama || UNUSED.some((pattern) => pattern.test(name))) {
      rmSync(path, { recursive: true, force: true })
      continue
    }
    // Commands of packages, some of them links to packages taken out.
    rmSync(join(path, 'node_modules', '.bin'), { recursive: true, force: true })
    if (name === 'better-sqlite3') trimSqlite(path)
    // llama.cpp's sources, to build it from.
    if (name === 'node-llama-cpp') rmSync(join(path, 'llama', 'gitRelease.bundle'), { force: true })
  }
  for (const own of ['.bin', '.pnpm']) rmSync(join(modules, own), { recursive: true, force: true })
  // The repository's own members (mobile, desktop) are links, to folders that go too.
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      rmSync(join(entry.parentPath, entry.name), { recursive: true, force: true })
    }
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
appendFileSync(join(out, 'pnpm-workspace.yaml'), '\nnodeLinker: hoisted\n')
for (const member of ['mobile', 'desktop']) {
  mkdirSync(join(out, member), { recursive: true })
  cpSync(join(root, member, 'package.json'), join(out, member, 'package.json'))
}

console.log('==> Installing its production dependencies')
run('pnpm', ['--filter', '.', 'install', '--prod', '--frozen-lockfile', '--ignore-scripts'], out, {
  // There it's pnpm.cmd, which only a shell runs.
  shell: process.platform === 'win32',
})

console.log('==> Leaving out what the engine never loads')
trim(join(out, 'node_modules'))
for (const member of ['mobile', 'desktop']) rmSync(join(out, member), { recursive: true })
for (const file of readdirSync(out)) if (file.endsWith('.map')) rmSync(join(out, file))

console.log('==> Smoke test: booting it as the app will')
await checkEngine(createRequire(join(root, 'desktop', 'package.json'))('electron'), out)
console.log(`==> Engine ready: ${(size(out) / 1024 / 1024).toFixed(0)} MB in desktop/engine`)
