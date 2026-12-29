import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import User from '#models/user'
import EmailChangedNotification from '#mails/email_changed_notification'
import MagicLinkService from '#services/magic_link_service'
import {
  assertRedirect,
  fakeMagicLinks,
  recentlyConfirmed,
  redeemMagicLink,
  withSignIn,
} from '#tests/helpers'

/**
 * Settings → Email: adding or changing the email you sign in with. Saved
 * only once the emailed link is opened, signed in to the account that asked.
 */

const PHONE = '+14155550123'

/** A phone-only account, as signing up with a number makes. */
function phoneOnly(fullName = 'Ada Lovelace', phone = PHONE) {
  return User.create({ email: null, phone, fullName })
}

/** Asks for a link to `email` as `user`. */
function requestLink(client: any, user: User, email: string) {
  return client
    .post('/settings/sign-in-email')
    .loginAs(user)
    .withSession(recentlyConfirmed())
    .withCsrfToken()
    .form({ email })
    .redirects(0)
}

/** Opens (POSTs) the add-email link as `user`. */
function confirmAs(client: any, user: User, path: string) {
  // Saving an email bumps the session version: a later request carries the new one.
  const version = user.sessionVersion ? { 'auth.session_version': user.sessionVersion } : {}
  return client.post(path).loginAs(user).withSession(version).withCsrfToken().redirects(0)
}

test.group('Sign-in email', (group) => {
  withSignIn(group)
  let links: ReturnType<typeof fakeMagicLinks>
  group.each.setup(() => {
    links = fakeMagicLinks()
    return () => links.restore()
  })
  group.each.teardown(async () => {
    for (const email of ['ada@example.com', 'new@example.com', 'grace@example.com']) {
      await MagicLinkService.clearCooldown(email)
    }
  })

  test('a phone-only account adds an email, and can then sign in with it', async ({
    client,
    assert,
  }) => {
    const ada = await phoneOnly()

    const sent = await requestLink(client, ada, ' Ada@Example.com ')
    assertRedirect(sent, '/settings/sign-in-email')
    // Nothing is saved until the link is opened.
    await ada.refresh()
    assert.isNull(ada.email)

    const [notice] = links.sent()
    assert.equal(notice.email, 'ada@example.com')
    assert.equal(notice.purpose, 'add_email')
    assert.equal(notice.subject, 'Confirm your new email')
    const path = links.lastPath()
    assert.match(path, /^\/settings\/sign-in-email\/confirm\//)

    // Opening the page (as an email scanner would) uses nothing up.
    for (let i = 0; i < 2; i++) {
      const opened = await client.get(path).loginAs(ada).accept('json')
      opened.assertBodyContains({ email: 'ada@example.com', wrongAccount: false })
    }

    const confirmed = await confirmAs(client, ada, path)
    assertRedirect(confirmed, '/settings/security')
    confirmed.assertFlashMessage('success', 'Email saved.')
    await ada.refresh()
    assert.equal(ada.email, 'ada@example.com')
    assert.isNotNull(ada.emailVerifiedAt)
    // The number still signs in too.
    assert.equal(ada.phone, PHONE)

    // Used once only.
    const reused = await confirmAs(client, ada, path)
    assertRedirect(reused, '/settings/security')
    reused.assertFlashMessage('error')

    // An emailed sign-in link now reaches the same account.
    await MagicLinkService.clearCooldown('ada@example.com')
    await MagicLinkService.sendFor('ada@example.com')
    assert.equal(links.sent().at(-1)!.purpose, 'login')
    const signedIn = await redeemMagicLink(client, links.lastPath())
    assert.exists(signedIn.session('auth_web'))
    assert.lengthOf(await User.all(), 1)
  })

  test('asking for a link is a security change', async ({ client }) => {
    const ada = await phoneOnly()
    const response = await client
      .post('/settings/sign-in-email')
      .loginAs(ada)
      .withCsrfToken()
      .form({ email: 'ada@example.com' })
      .redirects(0)
    assertRedirect(response, '/settings/security/confirm')
  })

  test('the link works only for the account that asked', async ({ client, assert }) => {
    const ada = await phoneOnly()
    const grace = await phoneOnly('Grace Hopper', '+14155550124')
    await requestLink(client, ada, 'ada@example.com')
    const path = links.lastPath()

    const opened = await client.get(path).loginAs(grace).accept('json')
    opened.assertBodyContains({ wrongAccount: true })

    const refused = await confirmAs(client, grace, path)
    assertRedirect(refused, '/settings/security')
    refused.assertFlashMessage('error')
    await grace.refresh()
    assert.isNull(grace.email)

    // Not used up: the right account can still use it.
    assertRedirect(await confirmAs(client, ada, path), '/settings/security')
    await ada.refresh()
    assert.equal(ada.email, 'ada@example.com')

    // Signed out, it asks to sign in (and comes back here afterward).
    await requestLink(client, grace, 'grace@example.com')
    assertRedirect(await client.get(links.lastPath()).redirects(0), '/login')
  })

  test('an add-email link never signs in or creates an account', async ({ client, assert }) => {
    const ada = await phoneOnly()
    await requestLink(client, ada, 'new@example.com')
    const token = links.lastPath().split('/').at(-1)!

    const asSignIn = await redeemMagicLink(client, `/auth/magic/${token}`)
    assertRedirect(asSignIn, '/login')
    assert.notExists(asSignIn.session('auth_web'))
    assert.isNull(await User.findBy('email', 'new@example.com'))
  })

  test('an email that signs in to another account is not moved, and only the inbox learns it', async ({
    client,
    assert,
  }) => {
    const grace = await User.create({
      email: 'grace@example.com',
      fullName: 'Grace Hopper',
      emailVerifiedAt: DateTime.now(),
    })
    const ada = await phoneOnly()

    // Asking looks the same as for a free email.
    const sent = await requestLink(client, ada, 'grace@example.com')
    assertRedirect(sent, '/settings/sign-in-email')
    sent.assertFlashMissing('error')

    const refused = await confirmAs(client, ada, links.lastPath())
    assertRedirect(refused, '/settings/security')
    refused.assertFlashMessage('error')
    await ada.refresh()
    await grace.refresh()
    assert.isNull(ada.email)
    assert.equal(grace.email, 'grace@example.com')
  })

  test('changing an email tells the old address; the same email is refused', async ({
    client,
    assert,
  }) => {
    const ada = await User.create({
      email: 'ada@example.com',
      fullName: 'Ada Lovelace',
      emailVerifiedAt: DateTime.now(),
    })

    const same = await requestLink(client, ada, 'ada@example.com')
    assert.include(String(same.flashMessages().inputErrorsBag?.email), 'already your email')
    assert.lengthOf(links.sent(), 0)

    await requestLink(client, ada, 'new@example.com')
    assertRedirect(await confirmAs(client, ada, links.lastPath()), '/settings/security')
    await ada.refresh()
    assert.equal(ada.email, 'new@example.com')
    // Its password stays salted with the identity it was made with.
    assert.equal(ada.passwordId, 'ada@example.com')
    links.mails.assertQueued(
      EmailChangedNotification,
      (notice) => notice.email === 'ada@example.com' && notice.newEmail === 'new@example.com'
    )
  })

  test('the page shows the pending email until it is cancelled', async ({ client }) => {
    const ada = await phoneOnly()
    const session = recentlyConfirmed({ 'sign_in_email.pending': 'ada@example.com' })
    const page = await client
      .get('/settings/sign-in-email')
      .loginAs(ada)
      .withSession(session)
      .accept('json')
    page.assertBodyContains({ email: null, pendingEmail: 'ada@example.com' })

    const cancelled = await client
      .post('/settings/sign-in-email/cancel')
      .loginAs(ada)
      .withSession(session)
      .withCsrfToken()
      .redirects(0)
    assertRedirect(cancelled, '/settings/sign-in-email')
    cancelled.assertSessionMissing('sign_in_email.pending')
  })
})
