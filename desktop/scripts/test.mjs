/** Runs the tests in dist. None can hang: a test has 10 seconds, and all of them together 30. */
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const late = AbortSignal.timeout(30_000)
run({ globPatterns: ['dist/**/*.test.js'], timeout: 10_000, concurrency: true, signal: late })
  .on('test:fail', () => (process.exitCode = 1))
  .compose(spec)
  .pipe(process.stdout)
