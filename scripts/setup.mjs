/**
 * First-run setup, the same on every OS: creates .env, gives it an APP_KEY,
 * and creates the database. Safe to run again: it never overwrites an
 * existing .env or key, and migrations only apply what's new.
 *
 *   pnpm install && pnpm run bootstrap
 *
 * scripts/setup.sh (macOS, Linux) and scripts/setup.ps1 (Windows) install
 * Node and pnpm first, then run this.
 *
 * Plain Node on purpose: `node ace generate:key` boots Adonis, and
 * start/env.ts refuses to boot without an APP_KEY.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const envPath = join(root, '.env')

const [major] = process.versions.node.split('.').map(Number)
if (major < 24) {
  console.error(`Chatter needs Node 24 or newer; this is ${process.version}.`)
  process.exit(1)
}

if (!existsSync(join(root, 'node_modules'))) {
  console.error('Install the dependencies first: pnpm install')
  process.exit(1)
}

// 1. .env
if (existsSync(envPath)) {
  console.log('✓ .env already exists, leaving its settings as they are')
} else {
  copyFileSync(join(root, '.env.example'), envPath)
  console.log('✓ Created .env from .env.example')
}

// 2. APP_KEY (same shape as `node ace generate:key`: 32 URL-safe characters)
const env = readFileSync(envPath, 'utf8')
const keyLine = /^APP_KEY=[ \t]*$/m
if (keyLine.test(env)) {
  const key = randomBytes(24).toString('base64url')
  writeFileSync(envPath, env.replace(keyLine, `APP_KEY=${key}`))
  console.log('✓ Generated APP_KEY')
} else if (/^APP_KEY=\S/m.test(env)) {
  console.log('✓ APP_KEY is already set')
} else {
  console.error('✗ .env has no APP_KEY line. Add one: APP_KEY=<32 random characters>')
  process.exit(1)
}

// 3. Database (SQLite lives in tmp/, see config/database.ts)
mkdirSync(join(root, 'tmp'), { recursive: true })
console.log('… Creating the database tables')
const migrate = spawnSync(process.execPath, ['ace', 'migration:run'], {
  cwd: root,
  stdio: 'inherit',
})
if (migrate.status !== 0) {
  console.error('✗ Migrations failed (see above).')
  process.exit(migrate.status ?? 1)
}

console.log(`
Chatter is ready. Start it with:

  pnpm dev

then open http://localhost:3333 (the port is PORT in .env).

Sign-in is off by default: the app runs as one local account and only asks
for a name. See README.md → Authentication to turn real accounts on.`)
