/**
 * Where the Email tab's mail comes from: the Chatter server, for Always on
 * mailboxes; this device's own copy of the person's vault, for Private ones
 * (lib/private_mail.ts); and in the desktop app also the mail engine for
 * mailboxes kept on this computer (lib/local_engine.ts). One message lives in
 * one place, told by its id: negative ones are the engine's, very large ones
 * the vault's. A folder, a count or a search is all of them put together.
 *
 * If the engine is down the tab carries on with the server's mail and says
 * so (`localMail.problem`), rather than failing.
 */
import { reactive } from 'vue'
import { localMailInUse, LocalEngineError, isLocalId } from '~/mail/lib/local_engine'
import { type Here, inPrivate, privateMail } from '~/mail/lib/private_mail'
import { MergedList, type Page } from '@shared/mail/merge'
import { isVaultNumber } from '@shared/mail/vault/seal'

export { addCounts, addCountsById } from '@shared/mail/merge'

export const localMail = reactive({
  /** Something is kept on this computer (the engine answers for it). */
  inUse: false,
  /** Why mailboxes on this computer aren't showing just now, if they aren't. */
  problem: null as string | null,
})

/** Whether the server has any mail of this person's: it isn't asked for some if not. */
export const serverMail = reactive({ keeps: true })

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

/**
 * The same question to all three. The server isn't asked if it has no mail
 * (`none` is its answer then), so Private mail opens without waiting for it.
 */
export async function everywhere<S, L = S, P = S>(
  none: S,
  fromServer: () => Promise<S>,
  fromEngine: () => Promise<L>,
  fromVault: (here: Here) => P | Promise<P>
): Promise<[S, L | null, P | null]> {
  const [[server, local], own] = await Promise.all([
    both(serverMail.keeps ? fromServer : async () => none, fromEngine),
    privateMail.here ? inPrivate(fromVault) : null,
  ])
  return [server, local, own]
}

/** Where a message (or draft, attachment, account) lives. */
export const homeOf = (id: number) =>
  isLocalId(id) ? 'local' : isVaultNumber(id) ? 'vault' : 'server'

/** One message (or draft, attachment, account): asked where it lives. */
export const where = <T>(id: number, fromServer: () => Promise<T>, fromEngine: () => Promise<T>) =>
  isLocalId(id) ? fromEngine() : fromServer()

/** Ids split by where they live. */
export function split(ids: number[]) {
  const at = (home: ReturnType<typeof homeOf>) => ids.filter((id) => homeOf(id) === home)
  return { server: at('server'), local: at('local'), vault: at('vault') }
}

/* ----------------------------- Lists, merged ------------------------------ */

const lists = new Map<string, MergedList<any>>()

/**
 * Page `page` of a list, from all three. Page 1 starts over; later pages carry on
 * from where the last one stopped (as the Email tab asks for them in turn).
 */
export async function mergedPage<M extends { date: string }>(
  key: string,
  page: number,
  fromServer: (page: number) => Promise<Page<M>>,
  fromEngine: (page: number) => Promise<Page<M>>,
  fromVault: (here: Here, page: number) => Page<M> | Promise<Page<M>>
): Promise<Page<M>> {
  const inUse = await askEngine()
  const { here } = privateMail
  if (!inUse && !here) return fromServer(page)
  if (!inUse && !serverMail.keeps) return inPrivate((own) => fromVault(own, page))
  let list = lists.get(key)
  if (page === 1 || !list) {
    let size = 0
    list = new MergedList<M>(
      [
        async (p) => {
          if (!serverMail.keeps) return null
          const result = await fromServer(p)
          size = Math.max(size, result.messages.length)
          return result
        },
        async (p) => {
          if (!privateMail.here) return null
          const result = await inPrivate((own) => fromVault(own, p))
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
      // As many as a page from any of them holds.
      () => Math.max(size, 1)
    )
    lists.set(key, list)
    // Only the newest few lists are kept.
    if (lists.size > 20) lists.delete(lists.keys().next().value!)
  }
  return list.next()
}
