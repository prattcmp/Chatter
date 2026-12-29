import { Worker } from 'node:worker_threads'
import { type Group, Test } from '@japa/runner/core'
import type { PluginFn } from '@japa/runner/types'

/**
 * Nothing in the tests may hang: whatever takes too long fails, saying what
 * it was. A test's own limit is its suite's, in adonisrc.ts, and `.timeout()`
 * is for the few that need more. The rest is here.
 *
 * Limits are around ten times what things take on a laptop, so a busy one
 * doesn't fail for nothing.
 */

/** A hook or a `cleanup()`: Japa itself puts no limit on them. */
const HOOK_MS = 10_000
/** One step in a browser: opening a page, finding an element, clicking it. */
export const WAIT_MS = 15_000
/** Loading the app and the test files. */
const START_MS = 60_000
/** Exiting by itself once the tests are done. Something left open keeps a process going. */
const EXIT_MS = 10_000
/** All of it, in one process. */
const RUN_MS = { tests: 5 * 60_000, browser: 15 * 60_000 }
/** For a limit to be noticed in here, before the process is ended for it. */
const GRACE_MS = 5_000

/**
 * A timer in this process can't stop code that never lets go of it (an
 * endless loop), so a thread beside it watches too, and ends the process.
 */
const thread = new Worker(new URL('./time_limits_thread.mjs', import.meta.url), { execArgv: [] })
thread.unref()
const expect = (what: string, ms: number) => thread.postMessage({ what, ms: ms + GRACE_MS })

type Hook = (...args: any[]) => any

/** `hook`, and the cleanup it may return, failing after HOOK_MS. */
function limited(hook: Hook, what: string): Hook {
  return async (...args) => {
    expect(what, HOOK_MS)
    let timer: NodeJS.Timeout
    const late = new Promise<never>((_, reject) => {
      const error = new Error(`${what} took over ${HOOK_MS / 1000} seconds`)
      timer = setTimeout(() => reject(error), HOOK_MS)
    })
    try {
      const undo = await Promise.race([hook(...args), late])
      return typeof undo === 'function' ? limited(undo, what) : undo
    } finally {
      clearTimeout(timer!)
    }
  }
}

/** Puts the limits on everything: the first of the plugins, so nothing is registered before. */
export const limitTime: PluginFn = ({ cliArgs, runner }) => {
  const suites = cliArgs._ ?? []
  const browser = suites.length === 0 || suites.includes('browser')
  thread.postMessage({ run: browser ? RUN_MS.browser : RUN_MS.tests })
  expect('Loading the tests', START_MS)

  for (const kind of ['setup', 'teardown', 'cleanup'] as const) {
    const add = Test.prototype[kind] as Hook
    Test.prototype[kind] = function (this: Test<any>, hook: Hook) {
      return add.call(this, limited(hook, `The ${kind} of "${this.title}"`))
    } as any
  }
  runner.onSuite((suite) => suite.onGroup(limitGroup))
  Test.executing((test) => {
    const { timeout } = test.options
    if (!timeout) throw new Error('Every test needs a time limit')
    expect(`"${test.title}"`, timeout)
  })
  Test.executed((test) => expect(`What comes after "${test.title}"`, HOOK_MS))
}

/** The hooks of a whole group. Its tests' are limited one by one. */
function limitGroup(group: Group) {
  for (const kind of ['setup', 'teardown'] as const) {
    const add = group[kind].bind(group) as Hook
    group[kind] = (hook: Hook) => add(limited(hook, `The ${kind} of "${group.title}"`))
  }
}

/** The tests are done: the process has to end by itself, and says what keeps it if it doesn't. */
export function limitExit() {
  expect('Exiting', EXIT_MS)
  setTimeout(() => {
    const open = process.getActiveResourcesInfo().join(', ')
    console.error(`\n✖ The tests are done, but something they left open keeps this going: ${open}`)
    process.exit(1)
  }, EXIT_MS).unref()
}
