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

  const send = (session: Session, slot: string, trusted = true, phone = PHONE) =>
    SmsCodeService.send(session, { slot, phone, purpose: 'code', trusted, data: null })

  test('a code works only for the request it was last sent for, even within one session', async ({
    assert,
    cleanup,
  }) => {
    const codes = fakeBird(cleanup)
    const session = fakeSession()
    assert.equal(await send(session, 'login'), 'sent')
    assert.equal(await send(session, 'confirm'), 'sent')
    const code = codes.get(PHONE)!
    assert.isFalse(await accepted(session, 'login', code))
    assert.isTrue(await accepted(session, 'confirm', code))
  })

  test("a code sent for one session doesn't work in another waiting on the same number", async ({
    assert,
    cleanup,
  }) => {
    // One number per case, so the cases don't share Bird's code or the owner's hold.
    const codes = fakeBird(cleanup)

    // Eve asks to sign in with Bob's number, then Bob asks for his own code.
    const [eve, bob] = [fakeSession(), fakeSession()]
    assert.equal(await send(eve, 'login', false), 'sent')
    assert.equal(await send(bob, 'confirm'), 'sent')
    const bobsCode = codes.get(PHONE)!
    assert.isFalse(await accepted(eve, 'login', bobsCode))
    // Eve's try didn't use up Bob's code.
    assert.isTrue(await accepted(bob, 'confirm', bobsCode))

    // The same when neither request is trusted: Bob signs in on a new computer
    // after Eve asked, and no hold protects him.
    const second = '+14155550124'
    const [eve2, bob2] = [fakeSession(), fakeSession()]
    await send(eve2, 'login', false, second)
    await send(bob2, 'login', false, second)
    const secondCode = codes.get(second)!
    const stolen = await SmsCodeService.check(eve2, 'login', secondCode)
    assert.deepEqual(stolen, { ok: false, reason: 'expired' })
    assert.isTrue(await accepted(bob2, 'login', secondCode))

    // A stranger asking later doesn't take the owner's code.
    const third = '+14155550125'
    const [bob3, eve3] = [fakeSession(), fakeSession()]
    assert.equal(await send(bob3, 'confirm', true, third), 'sent')
    await send(eve3, 'login', false, third)
    const thirdCode = codes.get(third)!
    assert.deepEqual(await SmsCodeService.check(eve3, 'login', thirdCode), {
      ok: false,
      reason: 'wrong',
    })
    assert.isFalse(await accepted(eve3, 'login', thirdCode))
  })
})
