import { test } from '@japa/runner'
import { type Host, MailServerError } from '#shared/mail/device/host'
import type { Chatter } from '#shared/mail/device/courier_api'
import { type MailJob, runMailJob } from '#shared/mail/device/jobs'
import { type Vacation, plainText } from '#shared/mail/device/vacation'

type Asked = { method: string; url: string; token: string; body: any }

/** Gmail or Microsoft, as far as this asks. */
function provider(reply: { settings: any; status?: number; scope?: string }) {
  const asked: Asked[] = []
  const forms: URLSearchParams[] = []
  let tokens = 0
  const refuse = () => Promise.reject(new MailServerError('refused'))
  const host: Host = {
    connect: refuse,
    decode: () => '',
    postForm: async (_url, form) => {
      const fields = new URLSearchParams(form)
      forms.push(fields)
      const claims = Buffer.from(JSON.stringify({ email: 'ada@example.com' })).toString('base64url')
      return {
        status: 200,
        body: JSON.stringify({
          access_token: `access-${++tokens} ${fields.get('scope') ?? ''}`.trim(),
          refresh_token: `refresh-${tokens}`,
          expires_in: 3600,
          id_token: `x.${claims}.x`,
          scope: reply.scope,
        }),
      }
    },
    api: async (method, url, token, body) => {
      asked.push({ method, url, token, body: body && JSON.parse(body) })
      if (reply.status) return { status: reply.status, body: JSON.stringify(reply.settings) }
      if (body && method === 'PUT') reply.settings = JSON.parse(body)
      if (body && method === 'PATCH') Object.assign(reply.settings, JSON.parse(body))
      return { status: 200, body: JSON.stringify(reply.settings) }
    },
  }
  const chatter: Chatter = {
    request: () => Promise.reject(new Error('The Chatter server hears nothing of it')),
    upload: () => Promise.reject(new Error('Nor this')),
  }
  const apps = { google: { clientId: 'g' }, microsoft: { clientId: 'm' } }
  const run = <J extends MailJob>(job: J) => runMailJob(host, chatter, apps, job)
  return { asked, forms, run }
}

const access = (its: 'google' | 'microsoft', vacation = true, refreshToken = `old-${its}`) => ({
  incoming: { host: 'x', port: 1, secure: true },
  outgoing: { host: 'x', port: 1, secure: true },
  login: { user: 'ada@example.com', provider: its, refreshToken, ...(vacation && { vacation }) },
})

const AWAY: Vacation = {
  enabled: true,
  startsAt: '2027-01-02T08:00:00.000Z',
  endsAt: '2027-01-09T17:30:00.000Z',
  subject: 'Away',
  body: 'Back <soon> & rested.\nAda',
  contactsOnly: true,
}

test.group('Vacation replies at the provider', () => {
  test('Gmail’s is set and read back', async ({ assert }) => {
    const { asked, run } = provider({ settings: { enableAutoReply: false } })
    const { result, refreshToken } = await run({
      kind: 'vacation',
      access: access('google'),
      set: AWAY,
    })
    assert.deepEqual(result, { vacation: AWAY, allowed: true, problem: null })
    assert.equal(refreshToken, 'refresh-1')
    assert.equal(asked[0].method, 'PUT')
    assert.equal(asked[0].token, 'access-1')
    assert.deepEqual(asked[0].body, {
      enableAutoReply: true,
      responseSubject: 'Away',
      responseBodyPlainText: AWAY.body,
      restrictToContacts: true,
      restrictToDomain: false,
      startTime: String(Date.parse(AWAY.startsAt!)),
      endTime: String(Date.parse(AWAY.endsAt!)),
    })
  })

  test('Microsoft’s is too, with a token for that alone', async ({ assert }) => {
    const settings = { automaticRepliesSetting: { status: 'disabled' } }
    const { asked, forms, run } = provider({ settings })
    const job = { kind: 'vacation' as const, access: access('microsoft') }
    const off = await run(job)
    assert.isFalse(off.result.vacation?.enabled)
    const { result } = await run({ ...job, set: AWAY })
    assert.deepEqual(result.vacation, { ...AWAY, subject: '' })
    assert.include(forms[0].get('scope')!, 'https://graph.microsoft.com/MailboxSettings.ReadWrite')
    assert.notInclude(forms[0].get('scope')!, 'outlook.office.com')
    const set = asked[1].body.automaticRepliesSetting
    assert.equal(set.status, 'scheduled')
    assert.deepEqual(set.scheduledEndDateTime, { dateTime: '2027-01-09T17:30:00', timeZone: 'UTC' })
    assert.equal(set.externalReplyMessage, 'Back &lt;soon&gt; &amp; rested.<br>Ada')

    const { result: open } = await run({
      ...job,
      set: { ...AWAY, startsAt: null, endsAt: null },
    })
    assert.isTrue(open.vacation?.enabled)
    assert.isNull(open.vacation?.endsAt)
  })

  test('asks the person first, and says what the provider said', async ({ assert }) => {
    const never = provider({ settings: {} })
    const job = { kind: 'vacation' as const, access: access('google', false) }
    const { result } = await never.run(job)
    assert.deepEqual(result, { vacation: null, allowed: false, problem: null })
    assert.lengthOf(never.asked, 0)

    // Taken back since.
    const error = (message: string) => ({ settings: { error: { message } }, status: 403 })
    const refused = provider(error('Insufficient Permission'))
    const again = await refused.run({ ...job, access: access('google', true, 'other-1') })
    assert.isFalse(again.result.allowed)
    const off = provider(
      error('Gmail API has not been used in project 1 before or it is disabled.')
    )
    const told = await off.run({ ...job, access: access('google', true, 'other-2') })
    assert.isTrue(told.result.allowed)
    assert.include(told.result.problem!, 'Gmail API has not been used')
  })

  test('the permission is only asked for when it’s needed', async ({ assert }) => {
    const settings = 'https://www.googleapis.com/auth/gmail.settings.basic'
    for (const [scope, granted] of [
      [`openid https://mail.google.com/ ${settings}`, true],
      // Google lets people leave it out.
      ['openid https://mail.google.com/', undefined],
    ] as const) {
      const { run } = provider({ settings: {}, scope })
      const redirect = 'http://127.0.0.1:1'
      const start = { kind: 'startSignIn' as const, provider: 'google' as const, redirect }
      const plain = await run(start)
      assert.notInclude(decodeURIComponent(plain.result.url), settings)
      const { result } = await run({ ...start, vacation: true })
      assert.include(decodeURIComponent(result.url), settings)
      const { result: signedIn } = await run({
        kind: 'finishSignIn',
        provider: 'google',
        redirect,
        start: result,
        callback: `${redirect}/?code=1&state=${result.state}`,
        vacation: true,
      })
      const login = signedIn!.access.login as { vacation?: boolean }
      assert.equal(login.vacation, granted)
    }
  })

  test('Microsoft’s mail tokens are asked for by name', async ({ assert }) => {
    const { forms, run } = provider({ settings: {} })
    const redirect = 'http://localhost:1'
    const { result } = await run({ kind: 'startSignIn', provider: 'microsoft', redirect })
    await run({
      kind: 'finishSignIn',
      provider: 'microsoft',
      redirect,
      start: result,
      callback: `${redirect}/?code=1&state=${result.state}`,
    })
    assert.include(forms[0].get('scope')!, 'IMAP.AccessAsUser.All')
    assert.notInclude(forms[0].get('scope')!, 'graph.microsoft.com')
  })

  test('what was written at the provider is shown as text', ({ assert }) => {
    const html =
      '<html><head><style>p{}</style></head><body><p>Hi,</p>\n<div>I&#39;m away&nbsp;&amp; <b>happy</b><br>Ada</div></body></html>'
    assert.equal(plainText(html), "Hi,\nI'm away & happy\nAda")
  })
})
