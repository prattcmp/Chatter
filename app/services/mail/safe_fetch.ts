import http from 'node:http'
import https from 'node:https'
import config from '@adonisjs/core/services/config'
import { assertPublicHost, publicLookup } from '#services/public_net'

/**
 * Web requests the server makes for addresses that came in mail: pictures
 * from elsewhere (when you choose to show them) and one-click unsubscribe
 * links. Anyone can send mail, so these addresses are untrusted. They may
 * only reach the public internet, never this machine or its network (a
 * mail could otherwise make the server call a router's admin page or a
 * cloud metadata address): every address a name resolves to is checked
 * as the connection is made, including after redirects.
 */

/** Tests talk to servers on this machine; nothing else may. */
function privateAllowed() {
  return config.get<boolean>('email.fetchPrivateAddresses', false)
}

export type SafeResponse = { status: number; contentType: string; body: Buffer; url: string }

type Options = {
  method?: 'GET' | 'POST'
  body?: string
  headers?: Record<string, string>
  maxBytes?: number
  timeoutMs?: number
  maxRedirects?: number
  /** http: as well as https: (pictures); unsubscribe links must be https. */
  allowHttp?: boolean
}

export async function safeFetch(url: string, options: Options = {}): Promise<SafeResponse> {
  const maxRedirects = options.maxRedirects ?? 3
  let current = url
  for (let hop = 0; ; hop++) {
    const response = await requestOnce(current, options)
    if (
      response.location &&
      hop < maxRedirects &&
      [301, 302, 303, 307, 308].includes(response.status)
    ) {
      current = new URL(response.location, current).toString()
      // A redirect after a POST is followed with a GET, as browsers do.
      if (response.status !== 307 && response.status !== 308) {
        options = { ...options, method: 'GET', body: undefined }
      }
      continue
    }
    return {
      status: response.status,
      contentType: response.contentType,
      body: response.body,
      url: current,
    }
  }
}

function requestOnce(
  url: string,
  options: Options
): Promise<{ status: number; contentType: string; body: Buffer; location?: string }> {
  return new Promise((resolve, reject) => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return reject(new Error('Not a web address.'))
    }
    const secure = parsed.protocol === 'https:'
    if (!secure && !(options.allowHttp && parsed.protocol === 'http:')) {
      return reject(new Error('Only https addresses are allowed.'))
    }
    if (parsed.username || parsed.password) return reject(new Error('Not allowed.'))
    try {
      assertPublicHost(parsed.hostname, privateAllowed())
    } catch (error) {
      return reject(error)
    }

    const maxBytes = options.maxBytes ?? 2 * 1024 * 1024
    const client = secure ? https : http
    const request = client.request(
      parsed,
      {
        method: options.method ?? 'GET',
        lookup: publicLookup(privateAllowed()),
        headers: {
          'User-Agent': 'Chatter',
          'Accept': '*/*',
          ...(options.body !== undefined
            ? { 'Content-Length': String(Buffer.byteLength(options.body)) }
            : {}),
          ...options.headers,
        },
        timeout: options.timeoutMs ?? 8000,
      },
      (response) => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            request.destroy(new Error('Too large.'))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            contentType: String(response.headers['content-type'] ?? ''),
            body: Buffer.concat(chunks),
            location: response.headers.location,
          })
        )
        response.on('error', reject)
      }
    )
    request.on('timeout', () => request.destroy(new Error('Timed out.')))
    request.on('error', reject)
    if (options.body !== undefined) request.write(options.body)
    request.end()
  })
}
