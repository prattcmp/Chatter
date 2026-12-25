import http from 'node:http'
import https from 'node:https'
import { assertPublicHost, publicLookup } from '#services/public_net'

/**
 * Fetches a page from the internet for a subscribed calendar, without
 * letting a link reach this server's own network: addresses on a private,
 * loopback, link-local or other special network are refused, also after a
 * redirect and whatever a name resolves to (the check runs on the address
 * actually connected to, so a name can't switch to a private one).
 */
export class FetchError extends Error {}

/** webcal:// is how calendar apps mark .ics links; it means https. */
export function normalizeCalendarUrl(input: string) {
  let text = input.trim()
  if (/^webcals?:\/\//i.test(text)) text = text.replace(/^webcals?:\/\//i, 'https://')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new FetchError('That isn’t a web address. Paste the calendar’s full link.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new FetchError('The link has to start with https://, http:// or webcal://.')
  }
  if (url.username || url.password) {
    throw new FetchError('Links with a user name and password in them aren’t supported.')
  }
  url.hash = ''
  return url.toString()
}

export interface FetchOptions {
  allowPrivate?: boolean
  maxBytes?: number
  timeoutMs?: number
  maxRedirects?: number
}

function request(url: URL, options: Required<FetchOptions>) {
  return new Promise<{ status: number; location?: string; body: Buffer }>((resolve, reject) => {
    try {
      assertPublicHost(url.hostname, options.allowPrivate)
    } catch {
      return reject(new FetchError('That link points to a private network address.'))
    }
    const client = url.protocol === 'https:' ? https : http
    const req = client.get(
      url,
      {
        lookup: publicLookup(options.allowPrivate),
        timeout: options.timeoutMs,
        headers: {
          'accept': 'text/calendar, text/plain;q=0.9, */*;q=0.5',
          'user-agent': 'Chatter (subscribed calendar refresh)',
        },
        // Don't pick up a proxy or keep sockets for these one-off fetches.
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume()
          return resolve({ status, location: res.headers.location, body: Buffer.alloc(0) })
        }
        const declared = Number(res.headers['content-length'] ?? 0)
        if (declared > options.maxBytes) {
          res.destroy()
          return reject(new FetchError('That calendar is too big to subscribe to.'))
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > options.maxBytes) {
            res.destroy()
            reject(new FetchError('That calendar is too big to subscribe to.'))
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => resolve({ status, body: Buffer.concat(chunks) }))
        res.on('error', reject)
      }
    )
    req.on('timeout', () => req.destroy(new FetchError('The calendar’s server took too long.')))
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error instanceof FetchError) return reject(error)
      if (error.code === 'E_BLOCKED_ADDRESS') {
        return reject(new FetchError('That link points to a private network address.'))
      }
      if (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN') {
        return reject(new FetchError('Couldn’t find that calendar’s server. Check the link.'))
      }
      reject(new FetchError('Couldn’t reach that calendar’s server.'))
    })
  })
}

/** The text at a calendar link, following up to a few redirects. */
export async function fetchCalendarText(link: string, opts: FetchOptions = {}) {
  const options: Required<FetchOptions> = {
    allowPrivate: opts.allowPrivate ?? false,
    maxBytes: opts.maxBytes ?? 5 * 1024 * 1024,
    timeoutMs: opts.timeoutMs ?? 15_000,
    maxRedirects: opts.maxRedirects ?? 3,
  }
  let url = new URL(normalizeCalendarUrl(link))
  for (let hop = 0; hop <= options.maxRedirects; hop++) {
    const res = await request(url, options)
    if (res.location) {
      url = new URL(normalizeCalendarUrl(new URL(res.location, url).toString()))
      continue
    }
    if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
      throw new FetchError(
        `The calendar’s server said no (HTTP ${res.status}). The link may have been turned off; make a new one in that calendar app.`
      )
    }
    if (res.status < 200 || res.status >= 300) {
      throw new FetchError(`The calendar’s server returned an error (HTTP ${res.status}).`)
    }
    const text = res.body.toString('utf8')
    if (!text.includes('BEGIN:VCALENDAR')) {
      throw new FetchError(
        'That link didn’t return a calendar. Check that you copied the whole link.'
      )
    }
    return text
  }
  throw new FetchError('The link redirected too many times.')
}
