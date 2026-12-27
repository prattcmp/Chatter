/**
 * Connections to mail servers for the website, in a worker of its own: only
 * this script may run WebAssembly (config/static.ts), and what libcurl.js
 * does to encrypt a large mailbox would hold up the page. They end in here
 * (shared/mail/tunnel/tls_host.ts), and the page (other_providers.ts) is
 * given what was said, one step at a time.
 *
 * It stores nothing. libcurl.js is served as it was published, in files of
 * its own (NOTICE.txt).
 */
import libraryUrl from 'libcurl.js?url'
import wasmUrl from 'libcurl.js/libcurl.wasm?url'
import {
  type Endpoint,
  MailServerError,
  type MailServerErrorKind,
  type Socket,
} from '@shared/mail/device/host'
import { httpPipes } from '@shared/mail/tunnel/pipe'
import { type TlsLibrary, tunnelHost } from '@shared/mail/tunnel/tls_host'

export type Step =
  | { do: 'connect'; endpoint: Endpoint; timeoutMs: number; headers: Record<string, string> }
  | { do: 'read'; timeoutMs: number }
  | { do: 'write'; bytes: Uint8Array }
  | { do: 'startTls' }
  | { do: 'close' }
/** `socket`: which connection, by the number the page gave it. */
export type Asked = Step & { id: number; socket: number }
export type Told = {
  id: number
  bytes?: Uint8Array | null
  failed?: { kind: MailServerErrorKind | null; message: string }
}

type Library = TlsLibrary & { load_wasm(url: string): Promise<void>; stderr: unknown }

let loading: Promise<Library> | null = null
const library = () =>
  (loading ??= (async () => {
    const { libcurl } = (await import(/* @vite-ignore */ libraryUrl)) as { libcurl: Library }
    // It has nothing to add to what the mail code says.
    libcurl.stderr = () => undefined
    await libcurl.load_wasm(new URL(wasmUrl, location.origin).href)
    return libcurl
  })().catch((error: unknown) => {
    loading = null
    throw error
  }))

const sockets = new Map<number, Socket>()

/** What was read, if that was asked. */
async function take(asked: Asked): Promise<Uint8Array | null> {
  if (asked.do === 'connect') {
    const host = tunnelHost(await library(), httpPipes(location.origin, asked.headers))
    sockets.set(asked.socket, await host.connect(asked.endpoint, asked.timeoutMs))
    return null
  }
  const socket = sockets.get(asked.socket)
  if (asked.do === 'close') {
    sockets.delete(asked.socket)
    socket?.close()
    return null
  }
  if (!socket) throw new MailServerError('closed')
  if (asked.do === 'read') return socket.read(asked.timeoutMs)
  if (asked.do === 'write') await socket.write(asked.bytes)
  else await socket.startTls()
  return null
}

self.addEventListener('message', async ({ data }: MessageEvent<Asked>) => {
  const { id } = data
  let told: Told
  try {
    told = { id, bytes: await take(data) }
  } catch (error) {
    const kind = error instanceof MailServerError ? error.kind : null
    told = { id, failed: { kind, message: (error as Error).message } }
  }
  self.postMessage(told)
})
