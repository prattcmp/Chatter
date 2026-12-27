/**
 * Getting a sign-in or a connected mail account back from the browser: a
 * listener on 127.0.0.1, on a random port, for one token (OAuth's loopback
 * redirect for desktop apps, RFC 8252). The page the browser ends on
 * (/auth/app-callback on the server) sends it to
 * http://127.0.0.1:<port>/handback?token=…, which needs no URL scheme. A
 * chatter:// link can't reach the app when it's run from the repository on
 * a Mac, where only an installed app may claim a scheme; this works for
 * both, and asks nothing of the browser.
 *
 * The token is useless without the verifier the page kept, so another
 * program reaching this port gains nothing. A listener stops after a token.
 * There are two: one for the flow under way (a new one replaces it, and it
 * gives up after a while), and one for emailed sign-in links, which may be
 * opened much later (see listenForEmailLink).
 */
import { createServer, type Server } from 'node:http'

const WAIT_MS = 10 * 60_000
const TOKEN = /^[\w-]{20,100}$/

/** What the browser shows once the app has the token (the app's colors, as the server's pages). */
const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8" />' +
  '<meta name="viewport" content="width=device-width, initial-scale=1" />' +
  '<meta name="color-scheme" content="light dark" /><title>Back in Chatter</title><style>' +
  ':root{color-scheme:light dark;--paper:light-dark(#f6f6fa,#0a0815);--card:light-dark(#fff,#120f22);' +
  '--ink:light-dark(#15112b,#ecebf6);--muted:light-dark(#6b6b82,#8d8ca5);--line:light-dark(#ececf4,#1f1c34)}' +
  'html,body{margin:0;min-height:100%;background:var(--paper);color:var(--ink)}' +
  "body{font:15px/1.55 Lato,system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;display:flex;" +
  'align-items:center;justify-content:center;min-height:100vh;padding:24px 16px;box-sizing:border-box}' +
  'main{max-width:26rem;width:100%;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}' +
  'h1{font-size:1.2rem;margin:0 0 8px}p{margin:0;color:var(--muted)}</style></head>' +
  '<body><main><h1>Back in Chatter</h1><p>Chatter has it from here. You can close this tab.</p></main></body></html>'

/** A listener of its own, giving up after `waitMs` (null: only once it's stopped). */
function handback(waitMs: number | null) {
  let server: Server | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  function stop() {
    if (timer) clearTimeout(timer)
    timer = null
    server?.close()
    server = null
  }

  /** Starts listening (replacing any earlier listener); resolves with the port. */
  function listen(onToken: (token: string) => void): Promise<number> {
    stop()
    return new Promise((resolve, reject) => {
      const listener = createServer((request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        const token = url.searchParams.get('token') ?? ''
        if (request.method !== 'GET' || url.pathname !== '/handback' || !TOKEN.test(token)) {
          response.writeHead(404).end()
          return
        }
        response
          .writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
          })
          .end(PAGE)
        // Once only.
        if (listener === server) {
          stop()
          onToken(token)
        }
      })
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address()
        if (!address || typeof address === 'string') {
          listener.close()
          reject(new Error('No port for the handback'))
          return
        }
        server = listener
        if (waitMs !== null) timer = setTimeout(stop, waitMs)
        resolve(address.port)
      })
    })
  }

  return { listen, stop }
}

/**
 * A page the provider itself sends back here, for a sign-in this app does
 * without the server (device_mail.ts): the whole address, or null when nothing
 * comes. What it says is checked by whoever asked (its `state`).
 */
export function listenForPage(): Promise<{
  port: number
  answer: Promise<string | null>
  stop: () => void
}> {
  return new Promise((resolve, reject) => {
    let done: (callback: string | null) => void
    const answer = new Promise<string | null>((settle) => (done = settle))
    const listener = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (request.method !== 'GET' || url.pathname !== '/' || !url.searchParams.has('state')) {
        response.writeHead(404).end()
        return
      }
      response
        .writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        })
        .end(PAGE)
      finish(url.toString())
    })
    const finish = (callback: string | null) => {
      clearTimeout(giveUp)
      listener.close()
      done(callback)
    }
    const giveUp = setTimeout(() => finish(null), WAIT_MS)
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address()
      if (address && typeof address !== 'string') {
        resolve({ port: address.port, answer, stop: () => finish(null) })
      } else reject(new Error('No port for the sign-in'))
    })
  })
}

const flow = handback(WAIT_MS)
const emailLink = handback(null)
let emailLinkPort: Promise<number> | null = null

export const listenForHandback = flow.listen

/**
 * The port for emailed sign-in links: the same one until a token comes, as
 * every link asked for meanwhile carries it.
 */
export function listenForEmailLink(onToken: (token: string) => void): Promise<number> {
  emailLinkPort ??= emailLink
    .listen((token) => {
      emailLinkPort = null
      onToken(token)
    })
    .catch((error) => {
      emailLinkPort = null
      throw error
    })
  return emailLinkPort
}

export function stopHandback() {
  flow.stop()
  emailLink.stop()
  emailLinkPort = null
}
