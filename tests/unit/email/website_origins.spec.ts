import { test } from '@japa/runner'
import { websiteClientIds, websiteOrigins } from '#services/mail/website_origins'

const GRAPH = 'https://graph.microsoft.com'
const MS_LOGIN = 'https://login.microsoftonline.com'
const GMAIL = 'https://gmail.googleapis.com'

const from = (vars: Record<string, unknown>) => websiteClientIds((key) => vars[key])

/**
 * A provider the website offers for Private mailboxes must be one its page
 * may reach: otherwise the browser blocks every call to it, and the person
 * only hears that the connection to the incoming server was lost.
 */
test.group('Website mail origins', () => {
  test('the Always on apps’ ids offer the website, and open its policy to them', ({ assert }) => {
    // As in production: no website ids of their own.
    const ids = from({ MICROSOFT_CLIENT_ID: 'ms-app', GOOGLE_CLIENT_ID: 'g-app' })
    assert.deepEqual(ids, { google: 'g-app', microsoft: 'ms-app' })
    assert.sameMembers(websiteOrigins(ids), [GMAIL, GRAPH, MS_LOGIN])

    assert.equal(from({ MICROSOFT_MAIL_CLIENT_ID: 'mail-app' }).microsoft, 'mail-app')
  })

  test('the website’s own ids come first, and empty ones count as none', ({ assert }) => {
    const ids = from({
      MICROSOFT_WEBSITE_MAIL_CLIENT_ID: 'web',
      MICROSOFT_CLIENT_ID: 'ms-app',
      GOOGLE_WEBSITE_MAIL_CLIENT_ID: '',
      GOOGLE_CLIENT_ID: 'g-app',
    })
    assert.deepEqual(ids, { google: 'g-app', microsoft: 'web' })
  })

  test('nothing offered, nothing reachable; GOOGLE_MAIL_OAUTH=false takes Gmail away', ({
    assert,
  }) => {
    assert.deepEqual(websiteOrigins(from({ MICROSOFT_CLIENT_ID: '' })), [])
    const noGmail = from({ GOOGLE_MAIL_OAUTH: false, GOOGLE_CLIENT_ID: 'g-app' })
    assert.isNull(noGmail.google)
    assert.notInclude(websiteOrigins(noGmail), GMAIL)
  })
})
