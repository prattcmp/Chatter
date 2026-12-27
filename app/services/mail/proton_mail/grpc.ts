/**
 * The little of gRPC that Proton Mail Bridge needs (bridge_client.ts): one
 * call, or one stream of answers, over HTTP/2 on its Unix socket. Messages are
 * protocol buffers, written and read here by field number.
 */
import { type ClientHttp2Session, connect, constants } from 'node:http2'
import { connect as connectTls } from 'node:tls'

/**
 * grpc-message is percent-encoded. One that isn't valid (cut off inside a
 * character, say) is read as it came: throwing here, in an event handler,
 * would take the whole web process down.
 */
export function readMessage(raw: string) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/* ----------------------------- Protocol buffers ---------------------------- */

function varint(value: number) {
  const bytes: number[] = []
  let rest = value
  while (rest > 0x7f) {
    bytes.push((rest % 0x80) | 0x80)
    rest = Math.floor(rest / 0x80)
  }
  bytes.push(rest)
  return Buffer.from(bytes)
}

/** A message from its fields' numbers. Empty ones are left out, as proto3 does. */
export function encode(fields: Record<number, string | Buffer | number | boolean | undefined>) {
  const parts: Buffer[] = []
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || value === false || value === 0 || value === '') continue
    if (typeof value === 'number' || value === true) {
      parts.push(varint(Number(field) * 8), varint(Number(value)))
    } else {
      const bytes = Buffer.from(value as string)
      parts.push(varint(Number(field) * 8 + 2), varint(bytes.length), bytes)
    }
  }
  return Buffer.concat(parts)
}

/** A message read by field number. What isn't there reads as empty, as in proto3. */
export class Fields {
  private values = new Map<number, (number | Buffer)[]>()

  constructor(bytes: Buffer) {
    let at = 0
    const number = () => {
      let value = 0
      for (let scale = 1; ; scale *= 0x80) {
        if (at >= bytes.length) throw new Error('A message from Bridge ends too early')
        const byte = bytes[at++]
        value += (byte & 0x7f) * scale
        if (byte < 0x80) return value
      }
    }
    while (at < bytes.length) {
      const tag = number()
      const field = Math.floor(tag / 8)
      let value: number | Buffer
      if (tag % 8 === 0) value = number()
      else {
        const size = tag % 8 === 2 ? number() : tag % 8 === 1 ? 8 : 4
        value = bytes.subarray(at, at + size)
        at += size
        if (at > bytes.length) throw new Error('A message from Bridge ends too early')
      }
      this.values.set(field, [...(this.values.get(field) ?? []), value])
    }
  }

  number(field: number) {
    const value = this.values.get(field)?.at(-1)
    return typeof value === 'number' ? value : 0
  }

  /** A "double", which takes eight bytes. */
  double(field: number) {
    const value = this.buffers(field).at(-1)
    return value?.length === 8 ? value.readDoubleLE() : 0
  }

  text(field: number) {
    return this.texts(field).at(-1) ?? ''
  }

  texts(field: number) {
    return this.buffers(field).map((value) => value.toString('utf8'))
  }

  /** A message inside this one, or null when it isn't there (an empty one is). */
  message(field: number) {
    return this.messages(field).at(-1) ?? null
  }

  messages(field: number) {
    return this.buffers(field).map((value) => new Fields(value))
  }

  private buffers(field: number) {
    return (this.values.get(field) ?? []).filter((value) => Buffer.isBuffer(value))
  }
}

/* ----------------------------------- gRPC ---------------------------------- */

export class GrpcError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

/** gRPC puts each message behind a flag (compressed: never here) and its length. */
function framed(message: Buffer) {
  const head = Buffer.alloc(5)
  head.writeUInt32BE(message.length, 1)
  return Buffer.concat([head, message])
}

export class GrpcClient {
  private session: ClientHttp2Session

  constructor(
    private options: {
      /** The Unix socket it listens on. */
      socket: string
      /** Its own certificate, for 127.0.0.1: nothing else is taken for it. */
      certificate: string
      /** Sent along with every call. */
      headers: Record<string, string>
    }
  ) {
    this.session = connect('https://127.0.0.1', {
      createConnection: () =>
        connectTls({
          path: options.socket,
          host: '127.0.0.1',
          ca: options.certificate,
          ALPNProtocols: ['h2'],
        }),
    })
    // Every call that's open fails too, and says so to whoever made it.
    this.session.on('error', () => undefined)
  }

  close() {
    this.session.destroy()
  }

  /** One call. Its method's full path, like "/grpc.Bridge/Login". */
  async call(path: string, message: Buffer = Buffer.alloc(0), timeout = 15_000) {
    let answer: Buffer = Buffer.alloc(0)
    await this.request(path, message, (bytes) => (answer = bytes), timeout)
    return new Fields(answer)
  }

  /** A call answered with one message after another, until either side ends it. */
  stream(path: string, message: Buffer, onMessage: (fields: Fields) => void) {
    return this.request(path, message, (bytes) => onMessage(new Fields(bytes)))
  }

  private request(
    path: string,
    message: Buffer,
    onMessage: (bytes: Buffer) => void,
    timeout?: number
  ) {
    return new Promise<void>((resolve, reject) => {
      const call = this.session.request({
        [constants.HTTP2_HEADER_METHOD]: 'POST',
        [constants.HTTP2_HEADER_PATH]: path,
        [constants.HTTP2_HEADER_CONTENT_TYPE]: 'application/grpc',
        [constants.HTTP2_HEADER_TE]: 'trailers',
        ...this.options.headers,
      })
      const late = timeout
        ? setTimeout(() => {
            call.close(constants.NGHTTP2_CANCEL)
            reject(new GrpcError(4, `${path} took too long`))
          }, timeout)
        : null
      let status: number | null = null
      let said = ''
      const outcome = (headers: Record<string, unknown>) => {
        if (headers['grpc-status'] === undefined) return
        status = Number(headers['grpc-status'])
        said = readMessage(String(headers['grpc-message'] ?? ''))
      }
      call.on('response', outcome)
      call.on('trailers', outcome)
      let waiting: Buffer = Buffer.alloc(0)
      call.on('data', (chunk: Buffer) => {
        waiting = Buffer.concat([waiting, chunk])
        while (waiting.length >= 5) {
          const end = 5 + waiting.readUInt32BE(1)
          if (waiting.length < end) return
          try {
            onMessage(waiting.subarray(5, end))
          } catch (error) {
            call.close(constants.NGHTTP2_CANCEL)
            return reject(error)
          }
          waiting = waiting.subarray(end)
        }
      })
      call.on('error', reject)
      call.on('close', () => {
        if (late) clearTimeout(late)
        if (status === 0) resolve()
        else reject(new GrpcError(status ?? 14, said || `${path} was cut off`))
      })
      call.end(framed(message))
    })
  }
}
