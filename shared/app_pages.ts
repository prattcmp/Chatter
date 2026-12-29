/**
 * The app's pages with data from the server at their own URL: the path, and
 * the component in frontend/pages. Links to a page use its route on the
 * server, so a path here has to be that route's. tests/unit/app_pages.spec.ts
 * checks both, since a mismatch only shows as "Not found" once someone clicks.
 */
export const APP_PAGES: [path: string, name: string][] = [
  ['/start', 'auth/name'],
  ['/login', 'auth/login'],
  ['/login/password', 'auth/password'],
  ['/login/code', 'auth/check_phone'],
  ['/login/verify', 'auth/verify'],
  ['/auth/check-email', 'auth/check_email'],
  ['/auth/magic/:token', 'auth/magic'],
  ['/invites/stop/:key', 'invites/stop'],
  ['/account/setup', 'auth/setup'],
  ['/settings/security', 'settings/security'],
  ['/settings/messages', 'settings/messages'],
  ['/settings/appearance', 'settings/appearance'],
  ['/settings/phone', 'settings/phone'],
  ['/settings/sign-in-email', 'settings/sign_in_email'],
  ['/settings/sign-in-email/confirm/:token', 'settings/sign_in_email_confirm'],
  ['/settings/security/confirm', 'settings/confirm'],
  ['/settings/security/confirm/link', 'settings/confirm_link_sent'],
  ['/settings/security/two-factor', 'settings/two_factor'],
  ['/settings/security/two-factor/sms', 'settings/two_factor_sms'],
  ['/settings/security/recovery-key', 'settings/recovery_key'],
  ['/settings/account/delete', 'settings/delete_account'],
]
