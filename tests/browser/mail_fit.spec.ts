import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from '@japa/runner'
import type { Page } from 'playwright'
import { storeRawMessage } from '#services/mail/mail_store'
import { freshMail, localUser } from '#tests/email_helpers'

const PHONE = { width: 393, height: 852 }

// A 1×1 transparent PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

const TEXT =
  'The library opens its new reading room on Saturday, and you can look around it first. '

/**
 * A newsletter as many are made: tables of a fixed width inside each other,
 * the outermost to one side (`align`), so its box doesn't count for the body's height.
 */
const newsletter = (extra = '') => `
  <table width="600" align="left" cellpadding="0" cellspacing="0"><tr><td width="600">
    <table width="600" style="width:600px;min-width:600px"><tr>
      <td style="padding:20px;font-size:16px">${TEXT.repeat(6)}</td>
    </tr></table>
    <table width="600"><tr>
      <td><table width="290"><tr><td>${TEXT}</td></tr></table></td>
      <td><table width="290"><tr><td>${TEXT}</td></tr></table></td>
    </tr></table>
    ${extra}
    <p id="last">The last line.</p>
  </td></tr></table>`

async function arrive(userId: number, body: string, type = 'text/html') {
  const raw = `From: news@example.com\r\nTo: ada@example.com\r\nSubject: News\r\nMessage-ID: <${Math.random()}@example.com>\r\nContent-Type: ${type}; charset=utf-8\r\n\r\n${body}`
  return (await storeRawMessage(userId, raw, { folder: 'inbox', source: 'imap' }))!
}

/** Opens a message and waits until it's drawn. */
async function open(page: Page, id: number) {
  await page.goto(`/mail/inbox/${id}`)
  await page.getByTestId('message-html').contentFrame().locator('body > *').first().waitFor()
}

/** The mail as it's drawn, read from the page around it (nothing runs in the frame). */
const drawn = (page: Page) =>
  page.getByTestId('message-html').evaluate((element) => {
    const frame = element as unknown as {
      clientWidth: number
      clientHeight: number
      contentDocument: any
    }
    const doc = frame.contentDocument
    const boxes = [...doc.body.querySelectorAll('*')].map((e: any) => e.getBoundingClientRect())
    return {
      width: frame.clientWidth,
      height: frame.clientHeight,
      right: Math.max(...boxes.map((box: any) => box.right)),
      bottom: Math.max(...boxes.map((box: any) => box.bottom)),
      scale: doc.body.style.transform as string,
      tables: [...doc.querySelectorAll('table')].map((e: any) => e.offsetWidth as number),
    }
  })

/**
 * HTML mail is shown whole: as wide as the screen and as tall as it is,
 * so the page scrolls and the mail inside it never does.
 */
test.group('Browser: fitting HTML mail', (group) => {
  freshMail(group)

  test('a newsletter wider than a phone is shown whole, also once its pictures are', async ({
    visit,
    assert,
    cleanup,
  }) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      res.end(PNG)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanup(() => void server.close())
    const picture = `http://127.0.0.1:${(server.address() as AddressInfo).port}/room.png`

    const user = await localUser()
    const { id } = await arrive(
      user.id,
      newsletter(`<img src="${picture}" width="600" style="max-width:600px" alt="The room">`)
    )
    const page = await visit('/mail')
    await page.setViewportSize(PHONE)
    await open(page, id)

    const before = await drawn(page)
    assert.isAtMost(before.right, before.width + 1)
    assert.isAtMost(before.bottom, before.height + 1)
    assert.isAbove(before.height, 300)
    // Its text wraps at its own size, rather than all of it getting smaller.
    assert.equal(before.scale, '')

    await page.getByTestId('show-images').click()
    await page.getByTestId('message-html').contentFrame().locator('img').waitFor()
    // As wide as the mail, the (square) picture makes it that much taller.
    await page.waitForFunction(
      (height) => (globalThis as any).document.querySelector('iframe').clientHeight > height,
      before.height + 200
    )
    const after = await drawn(page)
    assert.isAtMost(after.right, after.width + 1)
    assert.isAtMost(after.bottom, after.height + 1)

    // On its side there's room again.
    await page.setViewportSize({ width: 700, height: 393 })
    await page.waitForFunction(
      (width) => (globalThis as any).document.querySelector('iframe').clientWidth > width,
      after.width
    )
    await page.waitForTimeout(100)
    const turned = await drawn(page)
    assert.isAbove(turned.tables[0], after.tables[0])
    assert.isAtMost(turned.right, turned.width + 1)
    assert.isAtMost(turned.bottom, turned.height + 1)
  })

  test('what can’t get narrower is drawn smaller; what fits is left as designed', async ({
    visit,
    assert,
  }) => {
    const user = await localUser()
    const cells = Array.from({ length: 30 }, () => '<td style="padding:0 12px">1</td>').join('')
    const wide = await arrive(user.id, `<table><tr>${cells}</tr></table><p>After it.</p>`)
    const tall = await arrive(user.id, `<div style="min-height:100vh"><p>${TEXT}</p></div>`)
    const news = await arrive(user.id, newsletter())

    const page = await visit('/mail')
    await page.setViewportSize(PHONE)
    await open(page, wide.id)
    const small = await drawn(page)
    assert.include(small.scale, 'scale(0.')
    assert.isAtMost(small.right, small.width + 1)
    assert.isAtMost(small.bottom, small.height + 1)

    // "As tall as the screen" doesn't make the frame grow on and on.
    await open(page, tall.id)
    await page.waitForTimeout(300)
    const short = await drawn(page)
    assert.isBelow(short.height, 200)

    await page.setViewportSize({ width: 1400, height: 900 })
    await open(page, news.id)
    const large = await drawn(page)
    assert.equal(large.scale, '')
    assert.deepEqual(large.tables, [600, 600, 600, 290, 290])
    assert.isAtMost(large.bottom, large.height + 1)
  })

  test('plain text is as wide as the screen too', async ({ visit, assert }) => {
    const user = await localUser()
    const { id } = await arrive(user.id, TEXT.repeat(5), 'text/plain')
    const page = await visit('/mail')
    await page.setViewportSize(PHONE)
    await page.goto(`/mail/inbox/${id}`)
    const text = page.getByTestId('message-text')
    await text.waitFor()
    assert.isTrue(await text.evaluate((e) => e.scrollWidth <= e.clientWidth))
    assert.equal(await page.getByTestId('message-html').count(), 0)
  })
})
