/**
 * Fetches and sends mail on the website for mailboxes that aren't at Gmail or
 * Microsoft 365, in a worker of its own: hidden pages slow their timers down,
 * a large mailbox would hold up the page, and only this script may run
 * WebAssembly (config/static.ts). The same code as the apps'
 * (shared/mail/device), over connections that end in here
 * (shared/mail/tunnel/tls_host.ts).
 *
 * It's told everything with each job and stores nothing. libcurl.js is served
 * as it was published, in files of its own (NOTICE.txt).
 */
import libraryUrl from 'libcurl.js?url'
import wasmUrl from 'libcurl.js/libcurl.wasm?url'
import type { Chatter } from '@shared/mail/device/courier_api'
import { type MailJob, runMailJob } from '@shared/mail/device/jobs'
import { httpPipes } from '@shared/mail/tunnel/pipe'
import { type TlsLibrary, tunnelHost } from '@shared/mail/tunnel/tls_host'

export type Asked = { id: number; job: MailJob; key: string }
export type Told = { id: number; result?: unknown; problem?: string; signedOut: boolean }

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

async function run({ id, job, key }: Asked): Promise<Told> {
  let signedOut = false
  const ask = async (method: string, path: string, body: BodyInit | null, type?: string) => {
    const reply = await fetch(path, {
      method,
      body,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        ...(type && { 'Content-Type': type }),
      },
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5 * 60_000),
    }).catch(() => {
      throw new Error('Chatter didn’t answer. Try again in a moment.')
    })
    signedOut ||= reply.status === 401
    return { status: reply.status, body: (await reply.json().catch(() => null)) as unknown }
  }
  const chatter: Chatter = {
    request: (method, path, body) =>
      ask(method, path, body === undefined ? null : JSON.stringify(body), 'application/json'),
    upload: (path, bytes) => {
      const form = new FormData()
      form.append('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), 'file')
      return ask('POST', path, form)
    },
  }
  try {
    const host = tunnelHost(await library(), httpPipes(location.origin, key))
    const { result } = await runMailJob(host, chatter, {}, job)
    return { id, result, signedOut }
  } catch (error) {
    return { id, problem: (error as Error).message, signedOut }
  }
}

self.addEventListener('message', ({ data }: MessageEvent<Asked>) => {
  void run(data).then((told) => self.postMessage(told))
})
