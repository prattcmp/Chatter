import limiter from '@adonisjs/limiter/services/main'
import { errors as limiterErrors, type Limiter } from '@adonisjs/limiter'

/** At most `requests` with this `key` per `duration`. */
export type Limit = { key: string; requests: number; duration: string }

/** Uses one of `key`'s requests. False if there are none left. */
export async function allowed(limit: Limiter, key: string) {
  try {
    await limit.consume(key)
    return true
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return false
    throw error
  }
}

const storeOf = ({ requests, duration }: Limit) => limiter.use({ requests, duration })

/** Gives back what `takeAll` took, for something that didn't happen after all. */
export async function giveBack(limits: Limit[]) {
  for (const limit of limits) await storeOf(limit).decrement(limit.key)
}

/** Uses one request of every limit, or of none (and returns false) if one has run out. */
export async function takeAll(limits: Limit[]) {
  for (const [i, limit] of limits.entries()) {
    if (await allowed(storeOf(limit), limit.key)) continue
    await giveBack(limits.slice(0, i))
    return false
  }
  return true
}
