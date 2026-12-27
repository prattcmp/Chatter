import { test } from '@japa/runner'
import { isServerPage } from '#shared/server_pages'

test.group('Server pages', () => {
  test('sign-in hops, files and data are the server’s; the app’s own pages are not', ({
    assert,
  }) => {
    for (const path of [
      '/auth/google/callback',
      '/auth/app-callback',
      '/mail/oauth/google/go',
      '/mail/oauth/microsoft/go',
      '/mail/oauth/microsoft/callback',
      '/privacy',
      '/.well-known/apple-app-site-association',
      '/m/abc',
      '/api/calendar/feeds/abc.ics',
    ]) {
      assert.isTrue(isServerPage(path), path)
    }

    // The app’s own pages are not.
    for (const path of [
      '/chats',
      '/mail',
      '/mail/inbox/12',
      '/mail/window/messages/2',
      '/calendar',
      '/settings/email/accounts',
      '/auth/check-email',
      '/messages',
    ]) {
      assert.isFalse(isServerPage(path), path)
    }
  })
})
