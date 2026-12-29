/**
 * Runs the tests, split over several processes: most of their time is spent in
 * one busy process, so this is limited by the slowest share instead of the sum.
 * Each process has its own database and port.
 *
 *   pnpm test                    unit and functional tests, in parallel
 *   pnpm test:browser            browser tests, in parallel
 *   pnpm test --files users      anything else goes to `node ace test`, in one process
 *
 * A process that fails shows all its output; the others only show dots.
 * How long each file took is kept in tmp/test-times.json, to share them out
 * evenly next time. TEST_PROCESSES sets the number of processes.
 *
 * None of it can hang: each process limits its own steps and ends itself
 * (tests/time_limits.ts), and what gets past that is ended here.
 */
import { spawn, spawnSync } from 'node:child_process'
import { globSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const ace = (...args) =>
  spawnSync(process.execPath, ['ace', ...args], { cwd: root, stdio: 'inherit' }).status ?? 1

/** Ends a process that's still there by then. SIGKILL: a stuck one hears nothing else. */
const endAfter = (timeout) => ({ timeout, killSignal: 'SIGKILL' })

const args = process.argv.slice(2).filter((arg) => arg !== '--')
const browser = args[0] === 'browser'
if (browser) args.shift()
const suites = browser ? ['browser'] : ['unit', 'functional']
if (args.length) process.exit(ace('test', ...suites, ...args))

/** A minute after a process ends itself (tests/time_limits.ts), if it can't even do that. */
const RUN_MS = (browser ? 16 : 6) * 60_000

/**
 * What `node ace test` does first, once instead of in every process. It's done
 * when it says so: `ace codegen` starts the app as the web server does and
 * never stops it, so once anything has logged, the dev logger's worker
 * (start/logger/pretty_roll.js) keeps it open for good.
 */
const codegen = await new Promise((resolve) => {
  const child = spawn(process.execPath, ['ace', 'codegen'], { cwd: root, ...endAfter(60_000) })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (chunk) => {
      output += chunk
      if (!output.includes('Codegen files generated')) return
      child.kill()
      resolve({ ok: true, output })
    })
  }
  child.on('exit', (code, signal) => {
    if (signal === 'SIGKILL')
      output += '\n✖ `node ace codegen` took over a minute, so it was ended.'
    resolve({ ok: code === 0, output })
  })
})
if (!codegen.ok) {
  console.error(codegen.output)
  process.exit(1)
}

/* ------------------------------ Sharing out ------------------------------- */

const timesFile = join(root, 'tmp/test-times.json')
let times = {}
try {
  times = JSON.parse(readFileSync(timesFile, 'utf8'))
} catch {
  // The first run goes by file size.
}
const specs = suites.map((suite) => `tests/${suite}/**/*.spec.ts`)
const files = globSync(specs, { cwd: root }).map((path) => {
  const file = path.replaceAll('\\', '/')
  return { file, cost: times[file] ?? statSync(join(root, file)).size / 10 }
})
// More than there are cores: about a third of the time, a process waits for something.
// With a browser and its pages beside each, fewer.
const cores = availableParallelism()
const count = Math.min(
  Number(process.env.TEST_PROCESSES) ||
    (browser ? Math.min(Math.ceil(cores * 0.75), 4) : Math.min(Math.ceil(cores * 1.5), 8)),
  files.length
)
const shares = Array.from({ length: count }, () => ({ cost: 0, files: [] }))
for (const { file, cost } of files.sort((a, b) => b.cost - a.cost)) {
  const lightest = shares.reduce((a, b) => (b.cost < a.cost ? b : a))
  lightest.cost += cost
  lightest.files.push(file)
}

/* -------------------------------- Running --------------------------------- */

const started = Date.now()
const took = {}
const totals = { passed: 0, failed: 0, skipped: 0 }
let cut = 0

function run(share, index) {
  const port = String(3340 + index)
  const database = `test-${index}.sqlite3`
  const child = spawn(
    process.execPath,
    [
      '--import=@poppinss/ts-exec',
      '--enable-source-maps',
      '--max-semi-space-size=64',
      'bin/test.ts',
      ...suites,
      '--reporters=spec,ndjson',
      ...share.files.flatMap((file) => ['--files', file]),
    ],
    {
      cwd: root,
      ...endAfter(RUN_MS),
      env: {
        LOG_LEVEL: 'warn',
        // Compiled once for all of them, and kept for next time.
        NODE_COMPILE_CACHE: join(root, 'node_modules/.cache/tests'),
        FORCE_COLOR: process.stdout.isTTY ? '1' : '0',
        ...process.env,
        NODE_ENV: 'test',
        PORT: port,
        APP_URL: `http://localhost:${port}`,
        DB_DATABASE: database,
        VITE_CACHE_DIR: `node_modules/.vite-tests/${index}`,
      },
    }
  )
  let output = ''
  let finished = false
  const readLine = (line) => {
    if (!line.startsWith('{"')) return void (output += `${line}\n`)
    const event = JSON.parse(line)
    if (event.event === 'test:end') {
      took[event.relativePath] = (took[event.relativePath] ?? 0) + event.duration
      process.stdout.write(event.hasError ? '✖' : '·')
    } else if (event.aggregates) {
      finished = true
      for (const key of Object.keys(totals)) totals[key] += event.aggregates[key]
    }
  }
  let rest = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()
    lines.forEach(readLine)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk) => (output += chunk))
  return new Promise((resolve) => {
    // Something it started and left behind could hold its output open for good.
    child.on('exit', () => {
      setTimeout(() => [child.stdout, child.stderr].forEach((out) => out.destroy()), 2000).unref()
    })
    child.on('close', (code, signal) => {
      if (rest) readLine(rest)
      if (signal) output += `\n✖ This process was ended (${signal}).`
      if (!finished) cut++
      const ok = code === 0 && finished
      if (!ok) process.stdout.write(`\n${output}`)
      for (const end of ['', '-shm', '-wal'])
        rmSync(join(root, 'tmp', database + end), { force: true })
      resolve(ok)
    })
  })
}

const passed = (await Promise.all(shares.map(run))).every(Boolean)
if (passed) writeFileSync(timesFile, JSON.stringify({ ...times, ...took }))

const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(
  `\n${passed ? 'PASSED' : 'FAILED'}  ${totals.passed} passed, ${totals.failed} failed, ` +
    `${totals.skipped} skipped, in ${seconds} s over ${count} processes` +
    (cut ? ` (${cut} ended early, not counted)` : '')
)
process.exit(passed ? 0 : 1)
