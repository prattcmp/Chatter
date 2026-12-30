/**
 * Opens an installed app and sees that it's still running 15 seconds later,
 * then closes it. It opens its sign-in page, from the server it was built for.
 *
 *   node desktop/scripts/check_start.mjs <the app's program>
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const [program] = process.argv.slice(2)
if (!program) {
  console.error('Usage: node check_start.mjs <the app’s program>')
  process.exit(2)
}

const data = mkdtempSync(join(tmpdir(), 'chatter-start-'))
const app = spawn(program, [`--user-data-dir=${data}`], { stdio: 'inherit' })
const stopped = new Promise((resolve, reject) => {
  app.once('error', reject)
  app.once('exit', (code, signal) => resolve(code ?? signal))
})
const early = await Promise.race([
  stopped.then((reason) => ({ reason })),
  new Promise((resolve) => setTimeout(resolve, 15_000)),
])
if (early) {
  console.error(`The app stopped by itself: ${early.reason}`)
  process.exitCode = 1
} else {
  app.kill('SIGKILL')
  await stopped
  console.log('The app starts')
}
rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
