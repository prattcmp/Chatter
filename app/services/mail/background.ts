import logger from '@adonisjs/core/services/logger'

/**
 * Work done after a request has answered, one job at a time, in this
 * process: running rules on new mail (a local AI model may take a few
 * seconds) and writing changes back to IMAP servers. Jobs are lost if the
 * server stops; the next sync or "Run now" catches up.
 */
let tail: Promise<unknown> = Promise.resolve()
let pending = 0

export function runInBackground(name: string, job: () => Promise<unknown>) {
  pending++
  tail = tail
    .then(job)
    .catch((error) => logger.warn({ err: error, job: name }, 'Background job failed'))
    .finally(() => pending--)
}

/** Waits until every job queued so far (and any they queue) has run. For tests and shutdown. */
export async function drainBackground() {
  while (pending > 0) await tail
}
