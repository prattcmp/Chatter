import { BirdAPIError, BirdClient, BirdNotFoundError } from '@messagebird/sdk'
import config from '@adonisjs/core/services/config'
import type { Secret } from '@adonisjs/core/helpers'
import env from '#start/env'

/** People are waiting for this, so: one retry, and not for long. */
const TIMEOUT_MS = 6000
const MAX_RETRIES = 1

/** What went wrong, without Bird's own message: it can quote the phone number. */
export class BirdFailure extends Error {
  name = 'BirdFailure'
  /** Bird answered, so nothing was texted. Otherwise it may have been. */
  readonly refused: boolean

  constructor(error: unknown) {
    const answer = error instanceof BirdAPIError ? error : null
    super(
      answer
        ? `Bird: ${answer.statusCode} ${answer.errorName} (${answer.code}, request ${answer.requestId})`
        : `Bird: ${(error as Error).name}`
    )
    this.refused = answer !== null && answer.statusCode < 500
  }
}

/**
 * Ends the text with "@tochatter.app #123456": people see what it's for, and
 * phones only offer to fill it in on that site. Bird takes a plain https host.
 */
function autofill() {
  const { protocol, port, origin } = new URL(env.get('APP_URL'))
  return protocol === 'https:' && !port ? { autofill_origin: origin } : {}
}

function client() {
  const key = config.get<Secret<string> | undefined>('chatter.sms.birdApiKey')
  return new BirdClient({
    apiKey: key?.release() ?? '',
    timeout: TIMEOUT_MS,
    maxRetries: MAX_RETRIES,
    // Don't report what kind of environment we run in.
    defaultHeaders: { 'Bird-Enrichment': '0' },
  })
}

const verifications = () => client().verify.verifications

/**
 * Bird Verify (bird.com/docs/guides/verify): texts a code from Bird's own
 * number and checks what comes back. Bird makes the code; we never see it.
 */
export const birdVerify = {
  /** Within a minute of the last one to this number, that code stays valid and no text goes out. */
  async send(phone: string) {
    try {
      await verifications().create({
        to: { phone_number: phone },
        // Otherwise Bird may pick WhatsApp first.
        options: { channels: ['sms'], code_length: 6, language: 'en', ...autofill() },
      })
    } catch (error) {
      throw new BirdFailure(error)
    }
  },

  async check(phone: string, code: string): Promise<'right' | 'wrong' | 'expired'> {
    try {
      const result = await verifications().check({ to: { phone_number: phone }, code })
      if (result.success) return 'right'
      return result.reason === 'incorrect_code' ? 'wrong' : 'expired'
    } catch (error) {
      // Already used, or never sent.
      if (error instanceof BirdNotFoundError) return 'expired'
      throw new BirdFailure(error)
    }
  },
}

/** Bird SMS (bird.com/docs/guides/sms/sending-sms): texts our own words, from our own number. */
export const birdSms = {
  async send(phone: string, text: string) {
    try {
      await client().sms.send({
        from: config.get<string>('chatter.sms.from'),
        to: phone,
        text,
        category: 'service',
      })
    } catch (error) {
      throw new BirdFailure(error)
    }
  },
}
