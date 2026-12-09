import { existsSync } from 'node:fs'
import app from '@adonisjs/core/services/app'
import config from '@adonisjs/core/services/config'

export const LEGAL_PAGES = ['terms', 'privacy'] as const
export type LegalPage = (typeof LEGAL_PAGES)[number]

/**
 * The operator's own Terms and Privacy Policy (`chatter.legal` in
 * config/chatter.ts). They're optional files outside git, so everything
 * here checks that they exist rather than assuming it.
 */
export default class LegalPages {
  /** Absolute path of a page's HTML file. */
  static path(page: LegalPage) {
    return app.makePath(config.get<string>(`chatter.legal.${page}`))
  }

  static exists(page: LegalPage) {
    return existsSync(this.path(page))
  }

  /** Which pages exist, for showing links to them. */
  static available(): Record<LegalPage, boolean> {
    return { terms: this.exists('terms'), privacy: this.exists('privacy') }
  }
}
