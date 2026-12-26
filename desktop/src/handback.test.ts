import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listenForEmailLink, listenForHandback, stopHandback } from './handback'

const token = 'a-token_'.repeat(5)

test('takes one token on 127.0.0.1, then stops', async () => {
  const tokens: string[] = []
  const port = await listenForHandback((t) => tokens.push(t))
  assert.ok(port >= 1024)

  // Anything else is turned away, and doesn't count.
  const wrong = await fetch(`http://127.0.0.1:${port}/handback?token=short`)
  assert.equal(wrong.status, 404)
  const elsewhere = await fetch(`http://127.0.0.1:${port}/other?token=${token}`)
  assert.equal(elsewhere.status, 404)
  assert.deepEqual(tokens, [])

  const page = await fetch(`http://127.0.0.1:${port}/handback?token=${token}`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /Back in Chatter/)
  assert.deepEqual(tokens, [token])

  // Once only: the listener is gone.
  await assert.rejects(fetch(`http://127.0.0.1:${port}/handback?token=${token}`))
  assert.deepEqual(tokens, [token])
})

test('a new flow replaces the listener of an earlier one', async () => {
  const first: string[] = []
  const second: string[] = []
  const old = await listenForHandback((t) => first.push(t))
  const port = await listenForHandback((t) => second.push(t))
  await assert.rejects(fetch(`http://127.0.0.1:${old}/handback?token=${token}`))
  await fetch(`http://127.0.0.1:${port}/handback?token=${token}`)
  assert.deepEqual(first, [])
  assert.deepEqual(second, [token])
  stopHandback()
})

test('emailed links keep one port, whatever else starts, until a token comes', async () => {
  const links: string[] = []
  const onLink = (t: string) => links.push(t)
  const port = await listenForEmailLink(onLink)
  assert.equal(await listenForEmailLink(onLink), port)

  // A social sign-in started meanwhile has a listener of its own.
  const other: string[] = []
  assert.notEqual(await listenForHandback((t) => other.push(t)), port)

  await fetch(`http://127.0.0.1:${port}/handback?token=${token}`)
  assert.deepEqual(links, [token])
  assert.deepEqual(other, [])
  await assert.rejects(fetch(`http://127.0.0.1:${port}/handback?token=${token}`))

  // The next link gets a new listener.
  const next = await listenForEmailLink(onLink)
  await fetch(`http://127.0.0.1:${next}/handback?token=${token}`)
  assert.deepEqual(links, [token, token])
  stopHandback()
})
