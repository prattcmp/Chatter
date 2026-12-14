import { test } from '@japa/runner'
import type { Session } from '@adonisjs/session'
import { birdVerify } from '#services/bird_verify'
import SmsCodeService from '#services/sms_code_service'
import { overrideConfig, resetDatabase } from '#tests/helpers'

const PHONE = '+14155550123'

/** Just enough of a session for the code slots. */
function fakeSession() {
  const store = new Map<string, unknown>()
  return {
    put: (key: string, value: unknown) => store.set(key, structuredClone(value)),
    get: (key: string) => structuredClone(store.get(key)),
    forget: (key: string) => store.delete(key),
  } as unknown as Session
}

/** Bird as it behaves: one code per number, the newest replaces the last. */
function fakeBird(cleanup: (fn: () => void) => void) {
  const { send, check } = birdVerify
  const codes = new Map<string, string>()
  let next = 111111
  birdVerify.send = async (phone: string) => {
    codes.set(phone, String(next++))
  }
  birdVerify.check = async (phone: string, code: string) => {
    if (!codes.has(phone)) return 'expired'
    if (codes.get(phone) !== code) return 'wrong'
    codes.delete(phone)
    return 'right'
  }
  cleanup(() => Object.assign(birdVerify, { send, check }))
  return codes
}

/** Whether `code` was accepted in `slot`. */
async function accepted(session: Session, slot: string, code: string) {
  const result = await SmsCodeService.check(session, slot, code)
  return result.ok
}

test.group('SmsCodeService with Bird (L-B)', (group) => {
  group.each.setup(resetDatabase)
  group.each.setup(() => overrideConfig('chatter.sms.driver', 'bird'))

  const send = (session: Session, slot: string, trusted = true) =>
    SmsCodeService.send(session, { slot, phone: PHONE, purpose: 'code', trusted, data: null })

  test('a code works for the request it was sent for', async ({ assert, cleanup }) => {
    const codes = fakeBird(cleanup)
    const session = fakeSession()
    assert.equal(await send(session, 'a'), 'sent')
    const result = await SmsCodeService.check(session, 'a', codes.get(PHONE)!)
    assert.isTrue(result.ok)
  })

  test("a code sent for one session doesn't work in another one waiting on the same number", async ({
    assert,
    cleanup,
  }) => {
    const codes = fakeBird(cleanup)
    const eve = fakeSession()
    const bob = fakeSession()

    // Eve asks to sign in with Bob's number, then Bob asks for his own code.
    assert.equal(await send(eve, 'login', false), 'sent')
    assert.equal(await send(bob, 'confirm'), 'sent')
    const bobsCode = codes.get(PHONE)!

    assert.isFalse(await accepted(eve, 'login', bobsCode))
    // Eve's try didn't use up Bob's code.
    assert.isTrue(await accepted(bob, 'confirm', bobsCode))
  })

  test('the same holds when neither request is trusted', async ({ assert, cleanup }) => {
    const codes = fakeBird(cleanup)
    const eve = fakeSession()
    const bob = fakeSession()

    // Bob signs in on a new computer after Eve asked: no hold protects him.
    await send(eve, 'login', false)
    await send(bob, 'login', false)
    const bobsCode = codes.get(PHONE)!

    const stolen = await SmsCodeService.check(eve, 'login', bobsCode)
    assert.deepEqual(stolen, { ok: false, reason: 'expired' })
    assert.isTrue(await accepted(bob, 'login', bobsCode))
  })

  test("a stranger asking later doesn't take the owner's code", async ({ assert, cleanup }) => {
    const codes = fakeBird(cleanup)
    const bob = fakeSession()
    const eve = fakeSession()

    assert.equal(await send(bob, 'confirm'), 'sent')
    await send(eve, 'login', false)
    const code = codes.get(PHONE)!

    assert.deepEqual(await SmsCodeService.check(eve, 'login', code), {
      ok: false,
      reason: 'wrong',
    })
    assert.isFalse(await accepted(eve, 'login', code))
  })

  test('two slots in one session are separate too', async ({ assert, cleanup }) => {
    const codes = fakeBird(cleanup)
    const session = fakeSession()
    await send(session, 'login')
    await send(session, 'confirm')
    const code = codes.get(PHONE)!
    assert.isFalse(await accepted(session, 'login', code))
    assert.isTrue(await accepted(session, 'confirm', code))
  })
})
