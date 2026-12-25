import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from '@japa/runner'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import { FakeProton } from '#tests/proton_fake'

const BUNDLE = new URL('../../../desktop/dist/proton_bridge.cjs', import.meta.url)

/**
 * The bridge as the desktop app ships it: one CommonJS file with its
 * dependencies inlined (`pnpm desktop:build`). Skipped until that's built.
 */
test.group('Proton bridge, desktop bundle', () => {
  test('signs in, serves IMAP and sends through SMTP', async ({ assert, cleanup }) => {
    const core = createRequire(import.meta.url)(BUNDLE.pathname)
    const proton = await new FakeProton().start()
    cleanup(() => proton.stop())
    await proton.deliver({ subject: 'Desktop hello', body: 'From the bundle', labels: ['0'] })

    const login = new core.ProtonLogin({ baseUrl: proton.url })
    assert.equal(await login.start(proton.username, proton.password), 'done')
    const bridge = new core.ProtonBridge({
      vault: { saveSecrets: async () => {}, saveState: async () => {} },
      api: { baseUrl: proton.url },
      imap: { host: '127.0.0.1', port: 0 },
      smtp: { host: '127.0.0.1', port: 0 },
    })
    await bridge.listen()
    cleanup(() => bridge.stop())
    const record = core.ProtonBridge.recordFromLogin('desktop', login.result)
    bridge.add(record)
    await bridge.ready('desktop')

    const imap = new ImapFlow({
      host: '127.0.0.1',
      port: bridge.imapPort,
      secure: false,
      auth: { user: proton.email, pass: record.bridgePassword },
      logger: false,
    })
    await imap.connect()
    cleanup(() => imap.logout().catch(() => undefined))
    const lock = await imap.getMailboxLock('INBOX')
    try {
      const message = await imap.fetchOne('1', { envelope: true, source: true })
      assert.equal(message && message.envelope!.subject, 'Desktop hello')
    } finally {
      lock.release()
    }

    await nodemailer
      .createTransport({
        host: '127.0.0.1',
        port: bridge.smtpPort,
        secure: false,
        ignoreTLS: true,
        auth: { user: proton.email, pass: record.bridgePassword },
      })
      .sendMail({ from: proton.email, to: 'grace@proton.me', subject: 'Hi', text: 'Bundled' })
    assert.equal(proton.sent[0]?.body.trim(), 'Bundled')
  })
    .skip(!existsSync(BUNDLE), 'Build it first: pnpm desktop:build')
    .timeout(60_000)
})
