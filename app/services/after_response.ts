import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'

const running = new Set<Promise<void>>()

/**
 * Runs `job` once this request has been answered, so nothing about it (what
 * it finds, how long it takes, whether it fails) shows in the answer. Lost if
 * the server stops first.
 */
export function afterResponse(ctx: HttpContext, name: string, job: () => Promise<unknown>) {
  const done: Promise<void> = new Promise<void>((resolve) => ctx.response.onFinish(() => resolve()))
    .then(job)
    .catch((error) => logger.warn({ err: error, job: name }, 'Job after a response failed'))
    .then(() => void running.delete(done))
  running.add(done)
}

/** Waits until every job so far has run. For tests. */
export async function drainAfterResponse() {
  while (running.size) await Promise.all(running)
}
