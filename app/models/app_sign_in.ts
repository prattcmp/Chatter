import { AppSignInSchema } from '#database/schema'

export type AppSignInOutcome = 'sign_in' | 'check_email' | 'failed'

/**
 * A social sign-in from the iOS app, waiting to be picked up by its WebView.
 * See AppSignInService.
 */
export default class AppSignIn extends AppSignInSchema {
  declare outcome: AppSignInOutcome
}
