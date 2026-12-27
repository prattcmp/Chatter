/**
 * Runs the unit and functional tests, split over several processes: most of
 * their time is spent in one busy process, so this is limited by the slowest
 * share instead of the sum. Each process has its own database and port.
 *
 *   pnpm test                    everything, in parallel
 *   pnpm test --files users      anything else goes to `node ace test`, in one process
 *
 * A process that fails shows all its output; the others only show dots.
 * How long each file took is kept in tmp/test-times.json, to share them out
 * evenly next time. TEST_PROCESSES sets the number of processes.
 */
import { spawn, spawnSync } from 'node:child_process'
import { globSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const ace = (...args) =>
  spawnSync(process.execPath, ['ace', ...args], { cwd: root, stdio: 'inherit' }).status ?? 1

const args = process.argv.slice(2).filter((arg) => arg !== '--')
if (args.length) process.exit(ace('test', 'unit', 'functional', ...args))

/**
 * What `node ace test` does first, once instead of in every process. It's done
 * when it says so: `ace codegen` starts the app as the web server does and
 * never stops it, so once anything has logged, the dev logger's worker
 * (start/logger/pretty_roll.js) keeps it open for good.
 */
const codegen = await new Promise((resolve) => {
  const child = spawn(process.execPath, ['ace', 'codegen'], { cwd: root })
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
  child.on('exit', (code) => resolve({ ok: code === 0, output }))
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
const files = globSync('tests/{unit,functional}/**/*.spec.ts', { cwd: root }).map((path) => {
  const file = path.replaceAll('\\', '/')
  return { file, cost: times[file] ?? statSync(join(root, file)).size / 10 }
})
const count = Math.min(
  Number(process.env.TEST_PROCESSES) || Math.min(availableParallelism(), 6),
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

function run(share, index) {
  const port = String(3340 + index)
  const database = `test-${index}.sqlite3`
  const child = spawn(
    process.execPath,
    [
      '--import=@poppinss/ts-exec',
      '--enable-source-maps',
      'bin/test.ts',
      'unit',
      'functional',
      '--reporters=spec,ndjson',
      ...share.files.flatMap((file) => ['--files', file]),
    ],
    {
      cwd: root,
      env: {
        LOG_LEVEL: 'warn',
        FORCE_COLOR: process.stdout.isTTY ? '1' : '0',
        ...process.env,
        NODE_ENV: 'test',
        PORT: port,
        APP_URL: `http://localhost:${port}`,
        DB_DATABASE: database,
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
    child.on('close', (code) => {
      if (rest) readLine(rest)
      const ok = code === 0 && finished
      if (!ok) process.stdout.write(`\n${output}`)
      for (const end of ['', '-shm', '-wal'])
        rmSync(join(root, 'tmp', database + end), { force: true })
      resolve(ok)
    })
  })
}

const passed = (await Promise.all(shares.map(run))).every(Boolean)
if (passed) writeFileSync(timesFile, JSON.stringify(took))

const seconds = ((Date.now() - started) / 1000).toFixed(1)
console.log(
  `\n${passed ? 'PASSED' : 'FAILED'}  ${totals.passed} passed, ${totals.failed} failed, ` +
    `${totals.skipped} skipped, in ${seconds} s over ${count} processes`
)
process.exit(passed ? 0 : 1)
