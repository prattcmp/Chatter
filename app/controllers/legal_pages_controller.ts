import { readFile } from 'node:fs/promises'
import { errors } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import LegalPages, { type LegalPage } from '#services/legal_pages'

/**
 * Inline styles only: these documents are often exported from document
 * tools that style every element inline. Nothing else loads, and no script
 * runs. Replaces the site-wide policy (config/shield.ts) for these responses.
 */
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/**
 * /terms and /privacy: the operator's own HTML files (see LegalPages), sent
 * as they are. Public, signed in or not, since sign-in links to them.
 */
export default class LegalPagesController {
  async terms(ctx: HttpContext) {
    return this.send(ctx, 'terms')
  }

  async privacy(ctx: HttpContext) {
    return this.send(ctx, 'privacy')
  }

  private async send({ request, response }: HttpContext, page: LegalPage) {
    if (!LegalPages.exists(page)) {
      throw new errors.E_ROUTE_NOT_FOUND([request.method(), request.url()])
    }

    response.header('Content-Type', 'text/html; charset=utf-8')
    response.header('Content-Security-Policy', POLICY)
    return response.send(await readFile(LegalPages.path(page), 'utf8'))
  }
}
