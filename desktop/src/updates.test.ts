import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHECK_EVERY_MS,
  checkForUpdate,
  newestUpdate,
  RELEASES_URL,
  RETRY_AFTER_MS,
  watchForUpdates,
  type Update,
} from './updates'

const mac = { version: '0.1.0', platform: 'darwin', arch: 'arm64' }

/** A release as GitHub lists it, with the installers desktop.yml makes. */
const release = (version: string, more: object = {}) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: false,
  html_url: 'https://example.com/somewhere-else',
  assets: ['mac-arm64.dmg', 'mac-x64.dmg', 'windows-x64.exe'].map((file) => ({
    name: `Chatter-${version}-${file}`,
  })),
  ...more,
})

const page = (version: string) => ({
  version,
  url: `https://github.com/prattcmp/Chatter/releases/tag/v${version}`,
})

test('finds the newest release, wherever it is in the list', () => {
  const releases = [release('0.2.0'), release('0.10.0'), release('0.9.1'), release('0.1.0')]
  assert.deepEqual(newestUpdate(releases, mac), page('0.10.0'))
})

test('a pre-release counts, a draft doesn’t', () => {
  assert.deepEqual(newestUpdate([release('0.2.0', { prerelease: true })], mac), page('0.2.0'))
  assert.equal(newestUpdate([release('0.2.0', { draft: true })], mac), null)
})

test('nothing for the same version, an older one or none at all', () => {
  assert.equal(newestUpdate([release('0.1.0')], mac), null)
  assert.equal(newestUpdate([release('0.9.9')], { ...mac, version: '1.0.0' }), null)
  assert.equal(newestUpdate([], mac), null)
})

test('only a release with an installer for this computer', () => {
  const releases = [
    release('0.3.0', { assets: [{ name: 'Chatter-0.3.0-windows-x64.exe' }] }),
    release('0.2.0'),
    release('0.4.0', { assets: [] }),
  ]
  assert.deepEqual(newestUpdate(releases, mac), page('0.2.0'))
  assert.deepEqual(newestUpdate(releases, { ...mac, arch: 'x64' }), page('0.2.0'))
  assert.deepEqual(
    newestUpdate(releases, { ...mac, platform: 'win32', arch: 'x64' }),
    page('0.3.0')
  )
  // None are released for Linux: there's nothing to download.
  assert.equal(newestUpdate(releases, { ...mac, platform: 'linux', arch: 'x64' }), null)
})

test('skips anything that isn’t a version, and refuses what isn’t a list', () => {
  const odd = [null, {}, release('0.2.0', { tag_name: 'nightly' }), release('0.2.0-beta.1')]
  assert.equal(newestUpdate(odd, mac), null)
  assert.equal(newestUpdate([release('0.2.0', { assets: null })], mac), null)
  assert.throws(() => newestUpdate({ message: 'Not Found' }, mac))
})

test('asks GitHub, and fails when it says no or can’t be reached', async () => {
  const asked: string[] = []
  const answer = (body: string, status = 200) => {
    return async (url: string) => {
      asked.push(url)
      return new Response(body, { status })
    }
  }
  const found = await checkForUpdate(answer(JSON.stringify([release('0.2.0')])), mac)
  assert.deepEqual(found, page('0.2.0'))
  assert.deepEqual(asked, [RELEASES_URL])

  await assert.rejects(checkForUpdate(answer('{"message":"rate limit"}', 403), mac))
  // A Wi-Fi sign-in page.
  await assert.rejects(checkForUpdate(answer('<html></html>'), mac))
  await assert.rejects(checkForUpdate(() => Promise.reject(new TypeError('offline')), mac))
})

test('looks again later, sooner after a failure, and keeps what it found', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const answers: (Update | null | Error)[] = [
    new Error('offline'),
    page('0.2.0'),
    new Error(),
    null,
  ]
  let checks = 0
  const told: (Update | null)[] = []
  const stop = watchForUpdates(
    async () => {
      const answer = answers[checks++]
      if (answer instanceof Error) throw answer
      return answer
    },
    (update) => told.push(update)
  )
  await settle()
  assert.deepEqual([checks, told], [1, []])

  t.mock.timers.tick(RETRY_AFTER_MS)
  await settle()
  assert.deepEqual([checks, told], [2, [page('0.2.0')]])

  t.mock.timers.tick(CHECK_EVERY_MS - 1)
  await settle()
  assert.equal(checks, 2)
  t.mock.timers.tick(1)
  await settle()
  assert.deepEqual([checks, told.length], [3, 1])

  // The release was taken back.
  t.mock.timers.tick(RETRY_AFTER_MS)
  await settle()
  assert.deepEqual(told, [page('0.2.0'), null])

  stop()
  t.mock.timers.tick(CHECK_EVERY_MS)
  await settle()
  assert.equal(checks, 4)
})
