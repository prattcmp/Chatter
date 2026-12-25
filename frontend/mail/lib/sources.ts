/**
 * Where the Email tab's mail comes from: the Chatter server, and in the
 * desktop app also the mail engine for mailboxes kept on this computer
 * (lib/local_engine.ts). One message lives in one place, told by the sign of
 * its id; a folder, a count or a search is both put together.
 *
 * If the engine is down the tab carries on with the server's mail and says
 * so (`localMail.problem`), rather than failing.
 */
import { reactive } from 'vue'
import { localMailInUse, LocalEngineError, isLocalId } from '~/mail/lib/local_engine'
import { MergedList, type Page } from '@shared/mail/merge'

export { addCounts, addCountsById } from '@shared/mail/merge'

export const localMail = reactive({
  /** Something is kept on this computer (the engine answers for it). */
  inUse: false,
  /** Why mailboxes on this computer aren't showing just now, if they aren't. */
  problem: null as string | null,
})

let checked: Promise<boolean> | null = null

/** Whether to ask the engine at all (asked once; again after a mailbox is added here). */
export function askEngine() {
  checked ??= localMailInUse().then((inUse) => (localMail.inUse = inUse))
  return checked
}

/** After adding or removing a mailbox here. */
export function recheckEngine() {
  checked = null
  return askEngine()
}

/**
 * The same question to both. The engine's answer is null when nothing is
 * kept here, or when it can't answer (the problem is shown instead).
 */
export async function both<S, L = S>(
  fromServer: () => Promise<S>,
  fromEngine: () => Promise<L>
): Promise<[S, L | null]> {
  const asking = askEngine().then(async (inUse) => {
    if (!inUse) return null
    try {
      const answer = await fromEngine()
      localMail.problem = null
      return answer
    } catch (error) {
      localMail.problem =
        error instanceof LocalEngineError
          ? error.message
          : `Mailboxes on this computer: ${(error as Error).message}`
      return null
    }
  })
  const [server, local] = await Promise.all([fromServer(), asking])
  return [server, local]
}

/** One message (or draft, attachment, account): asked where it lives. */
export const where = <T>(id: number, fromServer: () => Promise<T>, fromEngine: () => Promise<T>) =>
  isLocalId(id) ? fromEngine() : fromServer()

/** Ids split by where they live. */
export function split(ids: number[]) {
  return { server: ids.filter((id) => !isLocalId(id)), local: ids.filter(isLocalId) }
}

/* ----------------------------- Lists, merged ------------------------------ */

const lists = new Map<string, MergedList<any>>()

/**
 * Page `page` of a list, from both. Page 1 starts over; later pages carry on
 * from where the last one stopped (as the Email tab asks for them in turn).
 */
export async function mergedPage<M extends { date: string }>(
  key: string,
  page: number,
  fromServer: (page: number) => Promise<Page<M>>,
  fromEngine: (page: number) => Promise<Page<M>>
): Promise<Page<M>> {
  const inUse = await askEngine()
  if (!inUse) return fromServer(page)
  let list = lists.get(key)
  if (page === 1 || !list) {
    let size = 0
    list = new MergedList<M>(
      [
        async (p) => {
          const result = await fromServer(p)
          size = Math.max(size, result.messages.length)
          return result
        },
        async (p) => {
          const [, result] = await both(
            async () => null,
            () => fromEngine(p)
          )
          if (result) size = Math.max(size, result.messages.length)
          return result
        },
      ],
      // As many as a page from either side holds.
      () => Math.max(size, 1)
    )
    lists.set(key, list)
    // Only the newest few lists are kept.
    if (lists.size > 20) lists.delete(lists.keys().next().value!)
  }
  return list.next()
}
