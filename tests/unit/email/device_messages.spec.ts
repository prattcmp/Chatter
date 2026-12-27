import { test } from '@japa/runner'
import { type AddressObject, type ParsedMail, simpleParser } from 'mailparser'
import { readDate, readMessage } from '#shared/mail/device/read_message'
import { type Outgoing, writeMessage } from '#shared/mail/device/write_message'
import { base64 } from '#shared/mail/device/host'
import { headerAddresses, readField } from '#shared/mail/device/headers'
import { nodeHost } from '#tests/device_host'

const { host } = nodeHost()
const lines = (...all: string[]) => all.join('\r\n')
/** One character per byte, for mail that isn't UTF-8. */
const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'))
const utf8 = (text: string) => new Uint8Array(Buffer.from(text))

const people = (field: AddressObject | AddressObject[] | undefined) =>
  [field ?? []]
    .flat()
    .flatMap((group) =>
      group.value
        .flatMap((entry) => entry.group ?? [entry])
        .map((entry) => ({ name: entry.name ?? '', address: (entry.address ?? '').toLowerCase() }))
    )
const tidy = (text: string | false | null | undefined) =>
  (text || '').replace(/\r\n/g, '\n').trimEnd()

/** The parts of a message Chatter keeps, as the server's reader (mailparser) has them. */
const asServer = (mail: ParsedMail) => ({
  messageId: mail.messageId ?? null,
  inReplyTo: mail.inReplyTo ?? null,
  references: [mail.references ?? []].flat().join(' ') || null,
  from: people(mail.from)[0] ?? null,
  to: people(mail.to),
  cc: people(mail.cc),
  replyTo: people(mail.replyTo),
  subject: mail.subject ?? '',
  date: mail.date?.toISOString() ?? null,
  html: tidy(mail.html),
  files: mail.attachments.map((file) => ({
    filename: file.filename ?? null,
    contentType: file.contentType,
    contentId: file.cid ?? null,
    content: file.content.toString('hex'),
  })),
})

const asDevice = (raw: Uint8Array) => {
  const mail = readMessage(raw, host)
  return {
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    references: mail.references,
    from: mail.from,
    to: mail.to,
    cc: mail.cc,
    replyTo: mail.replyTo,
    subject: mail.subject,
    date: mail.date,
    html: tidy(mail.html),
    files: mail.files.map((file) => ({
      filename: file.filename,
      contentType: file.contentType,
      contentId: file.contentId,
      content: Buffer.from(file.content).toString('hex'),
    })),
  }
}

const HEAD = [
  'From: "Hopper, Grace" <Grace@Example.org>',
  'To: Ada <ada@example.com>, bob@example.org (Bob), Team: "C. D" <c@example.org>, d@example.org;',
  'Message-ID: <a1@example.org>',
  'Date: Tue, 1 Dec 2026 09:30:00 +0130 (IST)',
  'MIME-Version: 1.0',
]

const MESSAGES: Record<string, Uint8Array> = {
  'plain text with folded headers': bytes(
    lines(
      ...HEAD,
      'Subject: A subject that goes on',
      '\tover two lines',
      'In-Reply-To: <b@example.org>',
      'References: <a@example.org>',
      ' <b@example.org>',
      '',
      'Hello',
      '',
      'there'
    )
  ),
  'encoded words, split inside a letter': bytes(
    lines(
      'From: =?iso-8859-1?Q?J=F6rg_M=FCller?= <joerg@example.org>',
      'To: =?UTF-8?B?w4l0w6k=?= <ete@example.org>',
      'Subject: =?UTF-8?B?R3LDvMOfZSDDvGJlciA=?= =?UTF-8?B?w4M=?= =?utf-8?q?_und_mehr?= ok',
      '',
      'x'
    )
  ),
  'raw UTF-8 headers and body': utf8(
    lines(
      'From: Zoë <zoe@example.org>',
      'Subject: Größe 📦',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      'Grüße 📦'
    )
  ),
  'an old character set, quoted-printable': bytes(
    lines(
      ...HEAD,
      'Subject: x',
      'Content-Type: text/html; charset="windows-1252"',
      'Content-Transfer-Encoding: Quoted-Printable',
      '',
      '<p>=93Caf=E9=94 costs =',
      '=80 5=3D5</p>   ',
      '<p>end</p>'
    )
  ),
  'Japanese in ISO-2022-JP': bytes(
    lines(
      ...HEAD,
      'Subject: =?ISO-2022-JP?B?GyRCRnxLXDhsGyhC?=',
      'Content-Type: text/plain; charset=ISO-2022-JP',
      '',
      '\x1b$BF|K\\8l\x1b(B'
    )
  ),
  'text and HTML, a picture inside, and files': bytes(
    lines(
      ...HEAD,
      'Subject: Files',
      'Cc: ',
      'Reply-To: <reply@example.org>',
      'Content-Type: multipart/mixed;',
      ' boundary="=_outer"',
      '',
      'This is a multi-part message.',
      '--=_outer',
      'Content-Type: multipart/related; boundary=inner',
      '',
      '--inner',
      'Content-Type: multipart/alternative; boundary="alt"',
      '',
      '--alt',
      'Content-Type: text/plain; charset=us-ascii',
      '',
      'Plain',
      '--alt',
      'Content-Type: text/html; charset=us-ascii',
      '',
      '<b>Rich</b> <img src="cid:pic@x">',
      '--alt--',
      '--inner',
      'Content-Type: image/png; name="dot.png"',
      'Content-ID: <pic@x>',
      'Content-Transfer-Encoding: base64',
      '',
      'iVBORw0KGgo',
      'AAAANSUhEUg==',
      '--inner--',
      '--=_outer',
      "Content-Type: application/pdf; name*=UTF-8''ignored.pdf",
      'Content-Transfer-Encoding: base64',
      "Content-Disposition: attachment; filename*0*=UTF-8''Rechnung%20f%C3%BCr; filename*1*=%20M%C3%A4rz.pdf",
      '',
      'JVBERi0xLjQK',
      '--=_outer',
      'Content-Type: text/csv',
      'Content-Disposition: attachment; filename="=?utf-8?B?w6QuY3N2?="',
      '',
      'a,b',
      '1,2',
      '--=_outer--',
      'after the end'
    )
  ),
  'cut off before the last boundary': bytes(
    lines(
      ...HEAD,
      'Subject: Cut',
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      'Content-Type: text/html',
      '',
      '<i>first</i>',
      '--b',
      'Content-Type: application/octet-stream; name=x.bin',
      'Content-Transfer-Encoding: base64',
      '',
      'AAEC'
    )
  ),
  'only line feeds': bytes(
    'From: a@example.org\nSubject: LF\nContent-Type: multipart/alternative; boundary=b\n\n--b\nContent-Type: text/html\n\n<p>hi</p>\n--b--\n'
  ),
}

test.group('Reading messages on a device', () => {
  for (const [name, raw] of Object.entries(MESSAGES)) {
    test(`reads ${name} as the server does`, async ({ assert }) => {
      const parsed = await simpleParser(Buffer.from(raw), {
        skipImageLinks: true,
        skipTextLinks: true,
        skipHtmlToText: true,
        skipTextToHtml: true,
      })
      const mine = asDevice(raw)
      const theirs = asServer(parsed)
      // mailparser says "now" for a message with no date.
      if (mine.date === null) theirs.date = null
      assert.deepEqual(mine, theirs)
      const { text } = readMessage(raw, host)
      if (parsed.text) assert.equal(tidy(text), tidy(parsed.text))
    })
  }

  test('text that only comes as HTML has no text of its own', ({ assert }) => {
    const mail = readMessage(MESSAGES['an old character set, quoted-printable'], host)
    assert.isNull(mail.text)
    assert.include(mail.html!, '“Café” costs € 5=5')
  })

  test('paragraphs wrapped for sending come back whole', ({ assert }) => {
    const mail = readMessage(
      bytes(
        lines(
          'Content-Type: text/plain; format=flowed',
          '',
          'One long ',
          'line.',
          '> quoted ',
          '> too',
          ' From here',
          '-- ',
          'Ada'
        )
      ),
      host
    )
    assert.equal(mail.text, 'One long line.\n> quoted too\nFrom here\n-- \nAda')
  })

  test('nothing in a message can stop it being read', ({ assert }) => {
    const nested = (depth: number): string =>
      depth
        ? lines(`Content-Type: multipart/mixed; boundary=b${depth}`, '', `--b${depth}`) +
          `\r\n${nested(depth - 1)}`
        : lines('Content-Type: text/plain', '', 'deep')
    for (const raw of [
      '',
      '\r\n',
      'no headers at all',
      'Subject: =?utf-8?B?????=',
      lines('Content-Type: multipart/mixed', '', '--', '--'),
      lines('Content-Type: text/plain; charset=made-up', '', '\xff\xfe'),
      lines('Content-Transfer-Encoding: base64', '', '!!!!='),
      lines('From: "unclosed <a@example.org', 'To: <<>>, ,;(', 'Date: never', '', 'x'),
      nested(200),
      `To: ${'a@example.org, '.repeat(5000)}\r\n\r\n`,
    ]) {
      const mail = readMessage(bytes(raw), host)
      assert.isArray(mail.files)
    }
  })

  test('dates and headers that are written oddly', ({ assert }) => {
    assert.equal(readDate('Tue, 01 Dec 26 09:30 PST'), '2026-12-01T17:30:00.000Z')
    assert.equal(readDate('1 Dec 2026 00:00:00 -0000'), '2026-12-01T00:00:00.000Z')
    assert.equal(readDate('2026-12-01T09:30:00Z'), '2026-12-01T09:30:00.000Z')
    assert.isNull(readDate('soon'))
    assert.deepEqual(headerAddresses('Undisclosed recipients:;', host), [])
    assert.deepEqual(headerAddresses('"a@b.example" <c@d.example>', host), [
      { name: 'a@b.example', address: 'c@d.example' },
    ])
    const field = readField('Text/Plain; Charset="a\\"b"; x=1; X=2', host)
    assert.equal(field.value, 'text/plain')
    assert.deepEqual(
      [...field.params],
      [
        ['charset', 'a"b'],
        ['x', '1'],
      ]
    )
  })
})

test.group('Writing messages on a device', () => {
  const message: Outgoing = {
    from: { name: 'Ada "the first" Lovelace', address: 'ada@example.com' },
    to: [
      {
        name: 'Jörg Müller mit einem sehr langen Namen, der umbrochen wird',
        address: 'j@example.org',
      },
      { name: '', address: 'bob@example.org' },
    ],
    cc: Array.from({ length: 30 }, (_, i) => ({
      name: `Person ${i}`,
      address: `p${i}@example.org`,
    })),
    replyTo: [],
    subject: 'Grüße 📦 und ein sehr langer Betreff, der über mehrere Zeilen geht, bis zum Schluss',
    text: 'Hallo Jörg,\n\n.ein Punkt\nLeerzeichen am Ende \nFrom here\n' + 'lang '.repeat(60),
    html: `<p>Hallo <b>Jörg</b> = ${'x'.repeat(300)}</p><img src="cid:pic@chatter">`,
    messageId: '<new@example.com>',
    inReplyTo: '<old@example.org>',
    references: '<first@example.org> <old@example.org>',
    date: new Date('2026-12-26T19:00:00Z'),
    files: [
      {
        filename: 'pic.png',
        contentType: 'image/png',
        contentId: 'pic@chatter',
        content: new Uint8Array([1, 2, 3]),
      },
      {
        filename: 'Übersicht über "alles", was wir im letzten Jahr gemacht haben und noch mehr.pdf',
        contentType: 'application/pdf',
        contentId: null,
        content: new Uint8Array(1000).map((_, i) => i),
      },
    ],
  }
  let marks = 0
  const boundary = () => `=_mark_${marks++}`

  test('what goes out reads back the same, here and on other mail readers', async ({ assert }) => {
    const raw = writeMessage(message, boundary)
    const parsed = await simpleParser(Buffer.from(raw), { skipImageLinks: true })
    assert.deepEqual(asDevice(raw), asServer(parsed))
    assert.equal(parsed.subject, message.subject)
    assert.deepEqual(people(parsed.from), [
      { name: 'Ada the first Lovelace', address: 'ada@example.com' },
    ])
    assert.deepEqual(people(parsed.to), message.to)
    assert.deepEqual(people(parsed.cc), message.cc)
    assert.equal(parsed.date!.getTime(), message.date.getTime())
    assert.equal(parsed.inReplyTo, message.inReplyTo)
    assert.deepEqual(parsed.references, ['<first@example.org>', '<old@example.org>'])
    assert.equal(tidy(parsed.text), message.text.trimEnd())
    assert.include(parsed.html as string, `<b>Jörg</b> = ${'x'.repeat(300)}`)
    assert.deepEqual(
      parsed.attachments.map((file) => [file.filename, file.contentDisposition, file.size]),
      [
        ['pic.png', 'inline', 3],
        [message.files[1].filename, 'attachment', 1000],
      ]
    )
    assert.deepEqual(new Uint8Array(parsed.attachments[1].content), message.files[1].content)
  })

  test('is plain ASCII in short lines, says nothing extra, and can’t be tricked into headers', ({
    assert,
  }) => {
    const raw = Buffer.from(writeMessage(message, boundary)).toString('latin1')
    assert.notMatch(raw, /[^\r\n\t\x20-\x7e]/)
    assert.isAtMost(Math.max(...raw.split('\r\n').map((line) => line.length)), 100)
    assert.notMatch(raw, /[^\r]\n|\r[^\n]/)
    assert.notMatch(raw, /^(bcc|x-mailer|user-agent):/im)
    assert.include(raw, 'Date: Sat, 26 Dec 2026 19:00:00 +0000')

    const sly = 'x\r\nBcc: eve@example.org'
    const tricked = Buffer.from(
      writeMessage(
        {
          ...message,
          subject: sly,
          from: { name: sly, address: 'ada@example.com' },
          inReplyTo: `<a>${sly}`,
          files: [{ ...message.files[1], filename: sly, contentType: `text/x${sly}` }],
        },
        boundary
      )
    ).toString('latin1')
    assert.notMatch(tricked, /^bcc:/im)
  })

  test('base64 of any length', ({ assert }) => {
    for (const length of [0, 1, 2, 3, 100, 70_000]) {
      const some = new Uint8Array(length).map((_, i) => (i * 7) % 256)
      assert.equal(base64(some), Buffer.from(some).toString('base64'))
    }
  })
})
