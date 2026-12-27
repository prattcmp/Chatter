/**
 * Vacation replies for a mailbox that only its owner's devices sign in to:
 * Gmail and Microsoft 365 have their own, which go out while every device is
 * off. This turns them on and off there, and the Chatter server hears nothing
 * of it, not even that there is one.
 */
import type { DeviceOAuthProvider } from '../oauth_providers.js'
import { type Host, MailServerError } from './host.js'

export type Vacation = {
  enabled: boolean
  /** ISO 8601. */
  startsAt: string | null
  endsAt: string | null
  /** Microsoft has none of its own: always empty there. */
  subject: string
  body: string
  contactsOnly: boolean
}

const URLS: Record<DeviceOAuthProvider, string> = {
  google: 'https://gmail.googleapis.com/gmail/v1/users/me/settings/vacation',
  microsoft: 'https://graph.microsoft.com/v1.0/me/mailboxSettings',
}
/** All that `Host.api` may ask. */
export const API_ORIGINS = Object.values(URLS).map((url) => /^https:\/\/[^/]+/.exec(url)![0])

/** Signed in, but not allowed to do this: the person has to say yes at the provider. */
export class NotAllowedError extends Error {
  name = 'NotAllowedError'
}

async function ask(
  host: Host,
  provider: DeviceOAuthProvider,
  token: string,
  method: string,
  body?: object
) {
  const reply = await host.api(method, URLS[provider], token, body ? JSON.stringify(body) : null)
  let json: any = null
  try {
    json = JSON.parse(reply.body)
  } catch {
    // Its status says enough.
  }
  if (reply.status === 401 || reply.status === 403) {
    // Google: the API isn't on in the app's project. That's the app's to mend, not the person's.
    const reason = String(json?.error?.message ?? '')
    if (/has not been used|is disabled/i.test(reason)) throw new MailServerError('said', reason)
    throw new NotAllowedError()
  }
  if (reply.status >= 300) {
    throw new MailServerError('said', json?.error?.message || `status ${reply.status}`)
  }
  return json
}

export async function readVacation(
  host: Host,
  provider: DeviceOAuthProvider,
  token: string
): Promise<Vacation> {
  const said = await ask(host, provider, token, 'GET')
  if (provider === 'google') {
    const at = (ms: unknown) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString() : null)
    return {
      enabled: Boolean(said?.enableAutoReply),
      startsAt: at(said?.startTime),
      endsAt: at(said?.endTime),
      subject: said?.responseSubject ?? '',
      body: said?.responseBodyPlainText || plainText(said?.responseBodyHtml ?? ''),
      contactsOnly: Boolean(said?.restrictToContacts),
    }
  }
  const now = said?.automaticRepliesSetting ?? {}
  const scheduled = now.status === 'scheduled'
  const at = (when: { dateTime?: string } | undefined) =>
    // In UTC unless asked otherwise, but without saying so.
    scheduled && when?.dateTime ? new Date(`${when.dateTime.slice(0, 19)}Z`).toISOString() : null
  return {
    enabled: scheduled || now.status === 'alwaysEnabled',
    startsAt: at(now.scheduledStartDateTime),
    endsAt: at(now.scheduledEndDateTime),
    subject: '',
    body: plainText(now.externalReplyMessage || now.internalReplyMessage || ''),
    contactsOnly: now.externalAudience === 'contactsOnly',
  }
}

export async function writeVacation(
  host: Host,
  provider: DeviceOAuthProvider,
  token: string,
  vacation: Vacation
) {
  const { enabled, startsAt, endsAt, subject, body, contactsOnly } = vacation
  if (provider === 'google') {
    const at = (iso: string | null) => (iso ? String(Date.parse(iso)) : undefined)
    await ask(host, provider, token, 'PUT', {
      enableAutoReply: enabled,
      responseSubject: subject,
      responseBodyPlainText: body,
      restrictToContacts: contactsOnly,
      restrictToDomain: false,
      startTime: at(startsAt),
      endTime: at(endsAt),
    })
    return
  }
  const at = (iso: string) => ({
    dateTime: new Date(iso).toISOString().slice(0, 19),
    timeZone: 'UTC',
  })
  const message = body && toHtml(body)
  await ask(host, provider, token, 'PATCH', {
    automaticRepliesSetting: {
      // Dates come in pairs there. With no last day, it goes on until it's turned off.
      ...(enabled && endsAt
        ? {
            status: 'scheduled',
            scheduledStartDateTime: at(startsAt ?? new Date().toISOString()),
            scheduledEndDateTime: at(endsAt),
          }
        : { status: enabled ? 'alwaysEnabled' : 'disabled' }),
      externalAudience: contactsOnly ? 'contactsOnly' : 'all',
      internalReplyMessage: message,
      externalReplyMessage: message,
    },
  })
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' }

const toHtml = (text: string) =>
  text
    .replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)
    .replace(/\r?\n/g, '<br>')

/** What someone wrote at the provider, to show in a text field. Never shown as HTML. */
export function plainText(html: string) {
  return html
    .replace(/<(style|head|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[\da-f]+|[a-z]+);/gi, (whole, name: string) => {
      const number = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
      if (name[0] === '#')
        return number > 0 && number < 0x110000 ? String.fromCodePoint(number) : ''
      return ENTITIES[name.toLowerCase()] ?? whole
    })
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
