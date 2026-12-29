/** Beside the tests (tests/time_limits.ts): ends their process if a step, or the whole run, takes too long. */
import { writeSync } from 'node:fs'
import { parentPort } from 'node:worker_threads'

function end(what, ms) {
  // Straight to the file: this process has no more turns to write in.
  writeSync(2, `\n✖ ${what} took over ${ms / 1000} seconds, so the tests were ended.\n`)
  process.kill(process.pid, 'SIGKILL')
}

let step
parentPort.on('message', ({ run, what, ms }) => {
  if (run) return void setTimeout(end, run, 'The whole run', run)
  clearTimeout(step)
  step = setTimeout(end, ms, what, ms)
})
