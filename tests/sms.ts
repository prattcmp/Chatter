import { Secret } from '@adonisjs/core/helpers'
import SmsService from '#services/sms_service'
import { overrideConfig } from '#tests/helpers'

let sent: ReturnType<typeof SmsService.fake>['sent'] = []

/** What would have been texted in this test, with `group.each.setup(fakeTexts)`. */
export const texts = {
  get sent() {
    return sent
  },
  /** Only those with a code: a taken number also gets a notice (ContactTakenService). */
  get codes() {
    return sent.filter(({ body }) => /^\d{6} is your/.test(body))
  },
  /** The 6-digit code in the newest text that has one. */
  get code() {
    return this.codes.at(-1)!.body.slice(0, 6)
  },
  /** One that isn't it. */
  get wrongCode() {
    return this.code === '000000' ? '111111' : '000000'
  },
}

export function fakeTexts() {
  const sms = SmsService.fake()
  sent = sms.sent
  return sms.restore
}

type BirdRequest = { url: string; authorization: string; body: any }

/** Texts go through Bird, whose part `answer` plays. Our own server may be called; nothing else. */
export function fakeBird(
  cleanup: (fn: () => void) => void,
  answer: (request: BirdRequest) => { status?: number; body: object }
) {
  cleanup(overrideConfig('chatter.sms.driver', 'bird'))
  cleanup(overrideConfig('chatter.sms.birdApiKey', new Secret('bk_us1_test')))
  const real = globalThis.fetch
  cleanup(() => void (globalThis.fetch = real))
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const { hostname } = new URL(request.url)
    if (hostname === 'localhost') return real(request)
    if (!hostname.endsWith('.bird.com')) throw new Error(`Unexpected request to ${hostname}`)
    const authorization = request.headers.get('authorization')!
    const { status = 200, body } = answer({
      ...{ url: request.url, authorization },
      body: await request.json(),
    })
    return Response.json(body, { status })
  }
}
