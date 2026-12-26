import { createHash, timingSafeEqual } from 'node:crypto'
import config from '@adonisjs/core/services/config'
import DefaultUserService from '#services/default_user_service'

type LocalMailConfig = { enabled: boolean; token: string; origin: string; name: string }

/** Open without the token: the health check, and the browser's half of Gmail/Microsoft/Yahoo sign-in (its own ticket and nonce cookie protect it). */
const OPEN = [/^\/health$/, /^\/mail\/oauth\/(google|microsoft|yahoo)\/(go|callback)$/]
/** The Email tab's data, for the app holding the token. */
const WITH_TOKEN = /^\/api\/mail(\/|$)/

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * The desktop app runs this server as its local mail engine
 * (config/local_mail.ts): sign-in is off, there's one user, and only the
 * Email tab's data is served, to the app holding the token.
 */
export default class LocalMailMode {
  static get config() {
    return config.get<LocalMailConfig>('local_mail')
  }

  static get enabled() {
    return this.config.enabled
  }

  /** What a request to `path` needs: nothing, the token, or it isn't served at all. */
  static access(path: string): 'open' | 'token' | 'none' {
    if (OPEN.some((pattern) => pattern.test(path))) return 'open'
    return WITH_TOKEN.test(path) ? 'token' : 'none'
  }

  /** Whether an Authorization header carries the token (compared in constant time). */
  static tokenMatches(header: string | undefined) {
    const token = this.config.token
    const given = /^Bearer (\S+)$/.exec(header ?? '')?.[1]
    if (!token || !given) return false
    return timingSafeEqual(digest(given), digest(token))
  }

  /**
   * The engine's one user (sign-in is off, so it's used for everything),
   * made by the first request. One query on a local SQLite file, so it's
   * simply asked each time rather than cached past a wiped database.
   */
  static ensureUser() {
    return DefaultUserService.create(this.config.name)
  }
}
