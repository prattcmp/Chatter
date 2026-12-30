import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  appPath,
  bundledFile,
  contentSecurityPolicy,
  isExternalUrl,
  isMainPath,
  isSignInUrl,
  isWindowPath,
  signInToken,
} from './paths'

test('separate windows show only a message or the composer', () => {
  assert.ok(isWindowPath('/mail/window/messages/12'))
  assert.ok(isWindowPath('/mail/window/compose'))
  assert.ok(isWindowPath('/mail/window/compose/7'))
  // Mail kept on this computer has negative ids.
  assert.ok(isWindowPath('/mail/window/messages/-12'))
  assert.ok(isWindowPath('/mail/window/compose/-7'))
  assert.ok(!isWindowPath('/mail/window/messages/--12'))
  assert.ok(!isWindowPath('/settings/security'))
  assert.ok(!isWindowPath('/chats'))
  assert.ok(!isWindowPath('/mail/window/messages/12?x=1'))
  assert.ok(!isWindowPath('https://example.com/mail/window/compose'))
})

test('a separate window can only send mail pages to the main one', () => {
  assert.ok(isMainPath('/mail/inbox'))
  assert.ok(isMainPath('/mail/label-12/44'))
  assert.ok(isMainPath('/mail/account-5/44'))
  assert.ok(isMainPath('/mail/account--5'))
  assert.ok(isMainPath('/mail/inbox/-44'))
  assert.ok(isMainPath('/mail/account--5/-44'))
  assert.ok(isMainPath('/mail/folder--3/-44'))
  assert.ok(isMainPath('/mail/drafts/compose/-3'))
  assert.ok(isMainPath('/mail/drafts/compose/3'))
  assert.ok(isMainPath('/mail/compose/3'))
  assert.ok(isMainPath('/mail/compose/-3'))
  assert.ok(isMainPath('/settings/email/rules'))
  assert.ok(!isMainPath('/settings/account/delete'))
  assert.ok(!isMainPath('//evil.example'))
})

test('only web and mail links leave the app', () => {
  assert.ok(isExternalUrl('https://example.com'))
  assert.ok(isExternalUrl('mailto:a@example.com'))
  assert.ok(!isExternalUrl('file:///etc/passwd'))
  assert.ok(!isExternalUrl('javascript:alert(1)'))
  assert.ok(!isExternalUrl('smb://share'))
})

test("recognizes the app's own pages", () => {
  assert.equal(appPath('app://chatter/calendar/week/2026-12-25'), '/calendar/week/2026-12-25')
  assert.equal(appPath('https://chatter/calendar'), null)
  assert.equal(appPath('app://chatter.evil.example/chats'), null)
})

test('bundled files stay inside the bundle', () => {
  const root = '/app/www'
  assert.equal(bundledFile(root, '/assets/app.js', join), join(root, 'assets', 'app.js'))
  assert.equal(bundledFile(root, '/mail/inbox', join), join(root, 'index.html'))
  assert.equal(bundledFile(root, '/../../etc/passwd', join), null)
  assert.equal(bundledFile(root, '/assets/%2e%2e/%2e%2e/secret.txt', join), null)
  assert.equal(bundledFile(root, '/assets/..%5c..%5csecret.txt', join), null)
  assert.equal(bundledFile(root, '/%E0%A4%A', join), null)
})

test('the page may talk to its server and the mail engine, nothing else', () => {
  const rule = contentSecurityPolicy('https://chatter.example.com')
    .split('; ')
    .find((part) => part.startsWith('connect-src'))
  assert.equal(rule, "connect-src 'self' https://chatter.example.com http://127.0.0.1:*")
})

test('the browser opens only sign-ins on the app’s own server', () => {
  const server = 'https://chat.example.com'
  assert.ok(isSignInUrl(`${server}/auth/google/app?challenge=abc`, server))
  assert.ok(!isSignInUrl('https://evil.example/auth/google/app', server))
  assert.ok(!isSignInUrl(`${server}/settings/security`, server))
})

test('only a sign-in link brings back a token', () => {
  const token = 'a'.repeat(43)
  assert.equal(signInToken(`chatter://auth/app-callback?token=${token}`), token)
  assert.equal(signInToken(`chatter://auth/other?token=${token}`), null)
  assert.equal(signInToken('chatter://auth/app-callback?token=<script>'), null)
  assert.equal(signInToken(`https://auth/app-callback?token=${token}`), null)
})
