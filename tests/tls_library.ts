import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { runInContext, createContext } from 'node:vm'
import type { TlsLibrary } from '#shared/mail/tunnel/tls_host'

/**
 * libcurl.js as the website uses it. It refuses to run in Node, so it's given
 * what a worker has. Its own file is run as it is, but for one authority in
 * the list it trusts, whose place is given to the test's (`authority`, a
 * certificate): the checking itself is the library's.
 */
type Library = TlsLibrary & {
  load_wasm(url: string): Promise<void>
  get_cacert(): string
  stderr: unknown
}

const folder = dirname(createRequire(import.meta.url).resolve('libcurl.js'))
const script = readFileSync(join(folder, 'libcurl.mjs'), 'utf8').replace(/^export /m, '')

async function load(wasm: Uint8Array<ArrayBuffer>) {
  const world: Record<string, unknown> = {
    AbortController,
    Blob,
    CustomEvent,
    Event,
    EventTarget,
    Headers,
    ReadableStream,
    Request,
    Response,
    TextDecoder,
    TextEncoder,
    URL,
    WebSocket,
    atob,
    btoa,
    clearInterval,
    clearTimeout,
    console,
    crypto,
    performance,
    queueMicrotask,
    setInterval,
    // It sets one for five minutes with each connection, which does nothing. Tests don't wait.
    setTimeout: (work: () => void, ms: number) =>
      ms > 60_000 ? setTimeout(work, ms).unref() : setTimeout(work, ms),
    importScripts() {},
    location: { href: 'http://localhost/', protocol: 'http:', host: 'localhost' },
    fetch: async () => new Response(wasm, { headers: { 'content-type': 'application/wasm' } }),
  }
  world.self = world
  createContext(world)
  const library = runInContext(`${script}\n;libcurl`, world) as Library
  library.stderr = () => undefined
  await library.load_wasm('http://localhost/libcurl.wasm')
  return library
}

const published = () => new Uint8Array(readFileSync(join(folder, 'libcurl.wasm')))

/** The library's WebAssembly, trusting `authority` (a certificate, DER) in place of another. */
export async function wasmTrusting(authority: Uint8Array) {
  const wasm = published()
  const library = await load(wasm)
  const [, first] = /-----BEGIN CERTIFICATE-----([^-]+)/.exec(library.get_cacert())!
  const place = Buffer.from(first.replace(/\s/g, ''), 'base64')
  const at = Buffer.from(wasm.buffer).indexOf(place)
  if (at < 0 || authority.length > place.length)
    throw new Error('No place for the test’s authority')
  wasm.fill(0, at, at + place.length)
  wasm.set(authority, at)
  return wasm
}

export const tlsLibrary = async (authority?: Uint8Array) =>
  load(authority ? await wasmTrusting(authority) : published())
