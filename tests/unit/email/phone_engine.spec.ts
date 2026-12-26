import { runInContext } from 'node:vm'
import { test } from '@japa/runner'
import type { Chatter } from '#shared/mail/device/courier_api'
import type { MailJob } from '#shared/mail/device/jobs'
import { startImapServer } from '#tests/imap'
import { phoneEngine } from '#tests/phone_engine'

const noChatter: Chatter = {
  request: () => Promise.reject(new Error('Not asked')),
  upload: () => Promise.reject(new Error('Not asked')),
}

test.group('The iPhone’s mail engine', () => {
  test('its UTF-8 is what a browser’s is', async ({ assert }) => {
    const { context } = await phoneEngine(noChatter)
    const theirs = (code: string, value: unknown) => {
      Object.assign(context, { value })
      return runInContext(code, context) as any
    }
    const texts = [
      '',
      'plain',
      'Entwürfe, 日本語 and 👩🏽‍💻',
      'half \ud83d pair',
      '\udc00',
      '\ufeffbom',
    ]
    for (const text of texts) {
      const encoded = theirs('new TextEncoder().encode(value)', text)
      assert.deepEqual([...encoded], [...new TextEncoder().encode(text)], text)
      assert.equal(encoded.byteOffset, 0)
    }
    const long = 'ä👍'.repeat(20_000)
    const bytes = [
      ...texts.map((text) => new TextEncoder().encode(text)),
      new TextEncoder().encode(long),
      // Bytes that aren't UTF-8, cut short, overlong, halves of pairs, too high.
      ...[
        [0xff, 0x41],
        [0xe2, 0x82],
        [0xe2, 0x82, 0x41],
        [0xc0, 0x80],
        [0xe0, 0x80, 0x80],
        [0xed, 0xa0, 0x80],
        [0xf4, 0x90, 0x80, 0x80],
        [0xf0, 0x9f, 0x91],
        [0x80, 0xbf, 0xc3],
      ].map((some) => new Uint8Array(some)),
    ]
    for (const some of bytes) {
      assert.equal(
        theirs('new TextDecoder().decode(value)', some),
        new TextDecoder().decode(some),
        String(some.subarray(0, 8))
      )
      let valid = true
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(some)
      } catch {
        valid = false
      }
      const strict = `(() => { try { new TextDecoder('utf-8', { fatal: true }).decode(value); return true } catch { return false } })()`
      assert.equal(theirs(strict, some), valid)
    }
  })

  test('says whether a mailbox’s settings work', async ({ assert, cleanup }) => {
    const imap = await startImapServer([], {}, { tls: true })
    cleanup(() => imap.close())
    const engine = await phoneEngine(noChatter)
    const job = (password: string, port = imap.port): MailJob => ({
      kind: 'check',
      access: {
        incoming: { host: 'localhost', port, secure: false },
        outgoing: { host: 'localhost', port: 1, secure: true },
        login: { user: 'testuser', password },
      },
    })
    const said = async (one: MailJob) => {
      const result = await engine.run(one)
      return (result as { problem: string }).problem
    }
    assert.include(await said(job('nope')), 'the incoming server didn’t accept'.replace('’', "'"))
    assert.include(await said(job('testpass', 1)), 'incoming server isn')
    assert.include(await said(job('testpass')), 'outgoing server isn')
  })
})
