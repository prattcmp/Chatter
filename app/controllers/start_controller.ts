import DefaultUserService from '#services/default_user_service'
import SessionVersionService from '#services/session_version_service'
import { nameValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

/**
 * Session key for a social provider's name, used only to prefill /start.
 * The account's name stays empty until the user confirms it there.
 */
export const SUGGESTED_NAME_KEY = 'auth.suggested_name'

/**
 * /start: the name step, asked once per account.
 *
 * - Auth disabled: the first visit asks for a name and creates the default
 *   account. After that, everyone goes straight to the app.
 * - Auth enabled: shown while the signed-in account has no name, which is
 *   the first sign-in (or a later one, if that was abandoned). Once the name
 *   is saved, this step never appears again.
 */
export default class StartController {
  async create(ctx: HttpContext) {
    const { inertia, auth, session, response } = ctx
    if (DefaultUserService.isActive()) {
      const user = await DefaultUserService.find()
      if (user) {
        await SessionVersionService.login(ctx, user)
        return response.redirect().toRoute('chats')
      }
      return inertia.render('auth/name', { fullName: '' })
    }

    // Set by the global silent-auth middleware.
    const user = auth.user
    if (!user) {
      return response.redirect().toRoute('auth_entry.create')
    }
    // The name is confirmed once; after that, this step is skipped.
    if (user.fullName) {
      return response.redirect().toRoute('chats')
    }

    return inertia.render('auth/name', { fullName: session.get(SUGGESTED_NAME_KEY) ?? '' })
  }

  async store(ctx: HttpContext) {
    const { request, auth, session, response } = ctx
    const { fullName } = await request.validateUsing(nameValidator)

    if (DefaultUserService.isActive()) {
      const user = await DefaultUserService.create(fullName)
      await SessionVersionService.login(ctx, user)
      return response.redirect().toRoute('chats')
    }

    // Set by the global silent-auth middleware.
    const user = auth.user
    if (!user) {
      return response.redirect().toRoute('auth_entry.create')
    }
    // Not a way to rename an account later.
    if (user.fullName) {
      return response.redirect().toRoute('chats')
    }

    user.fullName = fullName
    await user.save()
    session.forget(SUGGESTED_NAME_KEY)

    // Next: the optional password / 2FA step.
    return response.redirect().toRoute('account_setup.create')
  }
}
