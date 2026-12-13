import { test } from '@japa/runner'
import type { ApiClient } from '@japa/api-client'
import { DateTime } from 'luxon'
import mail from '@adonisjs/mail/services/main'
import User from '#models/user'
import { TestBrowser } from '#tests/chat_helpers'
import { overrideConfig, resetDatabase } from '#tests/helpers'

async function browserOf(client: ApiClient, name: string) {
  const user = await User.create({
    email: `${name.toLowerCase()}@example.com`,
    fullName: `${name} Full`,
    emailVerifiedAt: DateTime.now(),
  })
  const browser = await TestBrowser.open(client, user)
  await browser.chat.catchUp()
  return browser
}

const to = (name: string) => {
  const address = `${name.toLowerCase()}@example.com`
  return { address, label: address }
}

const link = 'https://example.com/post'
const preview = { url: link, title: 'A post', thumb: '/9j/4AAQSkZJRg==' }

const textOf = (browser: TestBrowser, chatId: string, body: string) =>
  browser.chat.messages(chatId).find((m) => m.payload.type === 'text' && m.payload.body === body)

test.group('Link previews', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.auth.enabled', true))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('travel inside the message, made by the sender', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const chatId = await ada.chat.start([to('Grace')], null, `Read ${link}`, { preview })
    await grace.chat.catchUp()

    assert.deepEqual(textOf(grace, chatId, `Read ${link}`)?.payload.preview, preview)
    // Nobody fetched anything for it: no request mentions the link.
    for (const browser of [ada, grace]) {
      assert.notInclude(JSON.stringify(browser.requests), 'example.com/post')
    }
  })

  test('are dropped when they point somewhere the text does not', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const chatId = await ada.chat.start([to('Grace')], null, 'Hello')
    await ada.chat.send(chatId, 'Read https://bank.example', undefined, undefined, preview)
    await grace.chat.catchUp()

    const message = textOf(grace, chatId, 'Read https://bank.example')
    assert.exists(message)
    assert.isUndefined(message?.payload.preview)
  })

  test('go when their message is deleted', async ({ client, assert }) => {
    const ada = await browserOf(client, 'Ada')
    const grace = await browserOf(client, 'Grace')
    const chatId = await ada.chat.start([to('Grace')], null, 'Hello')
    await ada.chat.send(chatId, link, undefined, undefined, preview)
    await grace.chat.catchUp()
    const sent = textOf(ada, chatId, link)!
    await ada.chat.deleteMessage(chatId, sent.memberId, sent.payload.ref)
    await grace.chat.catchUp()

    for (const browser of [ada, grace]) {
      const kept = browser.chat.messages(chatId).find((m) => m.payload.ref === sent.payload.ref)
      assert.isUndefined(kept?.payload.preview)
    }
  })
})
