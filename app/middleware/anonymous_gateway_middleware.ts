import { PassThrough } from 'node:stream'
import { isAppOrigin } from '#services/client_request'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { errors } from '@vinejs/vine'
import type { Infer } from '@vinejs/vine/types'
import { AnonymousError } from '#services/anonymous'
import StorageGuard from '#services/storage_guard'
import { networkOf } from '#services/network'
import BlobService from '#services/blob_service'
import DefaultUserService from '#services/default_user_service'
import FrontDoorService from '#services/front_door_service'
import MailboxService, { type ReadBox } from '#services/mailbox_service'
import PassService from '#services/pass_service'
import MailWakes from '#services/mail/mail_wakes'
import VaultService from '#services/vault_service'
import { anonymousValidators } from '#validators/anonymous'

type Operation = keyof typeof anonymousValidators
type Handlers = {
  [O in Exclude<Operation, 'mailbox/watch'>]: (
    input: Infer<(typeof anonymousValidators)[O]>,
    ip: string
  ) => Promise<unknown>
}

/** Operations that store new data, counted against StorageGuard's limits. */
const STORING = new Set<Operation>([
  'vault/write',
  'vault/blob/put',
  'vault/blobs/put',
  'blob/put',
  'blob/part',
  'mailbox/send',
  'board/post',
  'door/invite',
])

const handlers: Handlers = {
  'mailbox/create': (input) => MailboxService.create(input),
  'mailbox/keys': (input) => MailboxService.addKeys(input),
  'mailbox/bundle': (input) => MailboxService.bundle(input),
  'mailbox/send': (input) => MailboxService.send(input.messages),
  'mailbox/read': (input) => MailboxService.read(input.boxes),
  'mailbox/ack': (input) => MailboxService.ack(input.boxes, input.ids),
  'mailbox/remove': (input) => MailboxService.remove(input.boxes),
  'mailbox/rekey': (input) => MailboxService.rekey(input),
  'mailbox/notify': (input) => MailboxService.setNotifications(input.boxes, input.token),
  'board/create': (input) => MailboxService.createBoard(input),
  'board/post': (input) => MailboxService.post(input),
  'board/read': (input) => MailboxService.entries(input),
  'vault/create': (input) => VaultService.create(input),
  'vault/read': (input) => VaultService.changes(input),
  'vault/remove': (input) => VaultService.remove(input),
  'vault/write': (input) => VaultService.write(input),
  'vault/blob/put': (input) => VaultService.putBlob(input),
  'vault/blob/get': (input) => VaultService.getBlob(input),
  'vault/blob/remove': (input) => VaultService.removeBlobs(input),
  'vault/blobs/put': (input) => VaultService.putBlobs(input),
  'vault/blobs/get': (input) => VaultService.getBlobs(input),
  'vault/forget': (input) => VaultService.forget(input),
  'wake/clear': (input) => MailWakes.clear(input.ids),
  'blob/put': (input) => BlobService.put(input),
  'blob/part': (input) => BlobService.putPart(input),
  'blob/get': (input) => BlobService.get(input),
  'door/pass-key': () => PassService.publicKey(),
  'door/lookup': (input) => FrontDoorService.lookup(input),
  'door/invite': (input, ip) => FrontDoorService.invite(input, { network: networkOf(ip) }),
}

const PREFIX = '/m/'
/** A first message to 200 browsers, each with its signed handshake, or one image. */
const MAX_BODY_BYTES = 10 * 1024 * 1024
/** Generous: a whole office can share one address. */
const REQUESTS_PER_MINUTE = 3000
const STREAMS_PER_IP = 30
/**
 * Request bodies held in memory at once, across everyone. Past this, new
 * requests are turned away (503) until some finish, so many large uploads
 * at once can't run the server out of memory.
 */
const MAX_BUFFERED_BYTES = 256 * 1024 * 1024
const PING_MS = 25_000

/** Live connections, ended on shutdown: they'd keep the server from stopping. */
const live = new Set<PassThrough>()
app.terminating(() => {
  for (const stream of live) stream.end()
})

/**
 * Answers `POST /m/*`: everything that mustn't be linked to an account.
 *
 * It runs before every other middleware and never calls them, so these
 * requests have no session, no sign-in and no line in the request log. Ids
 * and tokens are in the body, never the URL, so a proxy's log has nothing
 * to record either. A request that brings a cookie is refused: it would
 * tell us who's asking, so it's a bug in the browser code.
 *
 * Limits are counted per IP, in memory, for a minute. Nothing is stored.
 */
export default class AnonymousGatewayMiddleware {
  private static requests = new Map<string, number>()
  private static streams = new Map<string, number>()
  private static windowEnds = 0

  /** Starts the per-minute request counts over, for tests that each act as a fresh visitor. */
  static resetLimits() {
    AnonymousGatewayMiddleware.requests.clear()
    AnonymousGatewayMiddleware.windowEnds = 0
  }

  async handle(ctx: HttpContext, next: NextFn) {
    const url = ctx.request.url(false)
    if (!url.startsWith(PREFIX)) return next()

    const { request, response } = ctx
    // The iOS app's bundled frontend calls from its own origin. Nothing
    // here uses cookies, so it gets no credentials, only permission to read.
    const origin = request.header('origin')
    if (isAppOrigin(origin)) {
      response.header('Access-Control-Allow-Origin', origin)
      response.header('Vary', 'Origin')
      if (request.method() === 'OPTIONS') {
        response.header('Access-Control-Allow-Methods', 'POST')
        response.header('Access-Control-Allow-Headers', 'content-type')
        response.header('Access-Control-Max-Age', '600')
        return response.noContent()
      }
    }
    response.header('Cache-Control', 'no-store')
    response.header('Referrer-Policy', 'no-referrer')
    response.header('X-Content-Type-Options', 'nosniff')
    const operation = url.slice(PREFIX.length) as Operation
    try {
      if (request.method() !== 'POST' || !Object.hasOwn(anonymousValidators, operation)) {
        throw new AnonymousError(404, 'not_found')
      }
      if (request.header('cookie')) throw new AnonymousError(400, 'cookie')
      // JSON only: other sites can't send that here without permission.
      if (!request.header('content-type')?.startsWith('application/json')) {
        throw new AnonymousError(415, 'invalid')
      }
      // Chat is between real accounts.
      if (DefaultUserService.isActive()) throw new AnonymousError(403, 'disabled')
      this.limit(request.ip())

      const { value, size } = await this.body(ctx)
      const input = await anonymousValidators[operation].validate(value)
      if (operation === 'mailbox/watch') {
        return await this.watch(ctx, (input as { boxes: ReadBox[] }).boxes)
      }
      const storing = STORING.has(operation)
      if (storing) {
        await StorageGuard.ensureRoom()
        StorageGuard.charge(request.ip(), size)
      }
      let result: unknown
      try {
        result = await handlers[operation](input as never, request.ip())
      } catch (error) {
        // Refused (a spent pass, a full mailbox) or failed: nothing was
        // stored, so it doesn't count against the day's allowance.
        if (storing) StorageGuard.refund(request.ip(), size)
        throw error
      }
      response.json(result ?? {})
    } catch (error) {
      if (error instanceof AnonymousError) {
        response.status(error.status).json({ error: error.code })
      } else if (error instanceof errors.E_VALIDATION_ERROR) {
        response.status(422).json({ error: 'invalid' })
      } else {
        // Database errors quote their values, so log only what kind it was.
        const { name, code } = error as Error & { code?: string }
        logger.error({ operation, name, code }, 'Anonymous request failed')
        response.status(500).json({ error: 'failed' })
      }
    }
  }

  private limit(ip: string) {
    const { requests } = AnonymousGatewayMiddleware
    if (Date.now() > AnonymousGatewayMiddleware.windowEnds) {
      requests.clear()
      AnonymousGatewayMiddleware.windowEnds = Date.now() + 60_000
    }
    const count = (requests.get(ip) ?? 0) + 1
    requests.set(ip, count)
    if (count > REQUESTS_PER_MINUTE) throw new AnonymousError(429, 'slow_down')
  }

  /** Bytes of request bodies being read right now (see MAX_BUFFERED_BYTES). */
  private static buffered = 0

  private async body(ctx: HttpContext): Promise<{ value: unknown; size: number }> {
    const chunks: Buffer[] = []
    let size = 0
    try {
      for await (const chunk of ctx.request.request) {
        size += chunk.length
        AnonymousGatewayMiddleware.buffered += chunk.length
        if (size > MAX_BODY_BYTES) throw new AnonymousError(413, 'too_large')
        if (AnonymousGatewayMiddleware.buffered > MAX_BUFFERED_BYTES) {
          throw new AnonymousError(503, 'busy')
        }
        chunks.push(chunk)
      }
      try {
        return { value: JSON.parse(Buffer.concat(chunks).toString('utf8')), size }
      } catch {
        throw new AnonymousError(422, 'invalid')
      }
    } finally {
      AnonymousGatewayMiddleware.buffered -= size
    }
  }

  /**
   * Holds the response open and writes a mailbox's id on its own line
   * whenever something arrives in it. An empty line keeps it alive.
   */
  private async watch(ctx: HttpContext, boxes: ReadBox[]) {
    const { streams } = AnonymousGatewayMiddleware
    const ip = ctx.request.ip()
    if ((streams.get(ip) ?? 0) >= STREAMS_PER_IP) throw new AnonymousError(429, 'slow_down')
    /**
     * Counted before the first await: requests that arrive together would
     * otherwise all pass the check above before any of them is counted.
     * Every way out below gives the slot back exactly once.
     */
    streams.set(ip, (streams.get(ip) ?? 0) + 1)
    let released = false
    const release = () => {
      if (released) return
      released = true
      const left = (streams.get(ip) ?? 1) - 1
      if (left > 0) streams.set(ip, left)
      else streams.delete(ip)
    }

    let open: Awaited<ReturnType<typeof MailboxService.readable>>
    try {
      open = await MailboxService.readable(boxes)
    } catch (error) {
      release()
      throw error
    }
    const stream = new PassThrough()
    const listeners = open.map(({ id }) => ({ id, notify: () => stream.write(`${id}\n`) }))
    for (const { id, notify } of listeners) MailboxService.arrivals.on(id, notify)
    live.add(stream)
    const ping = setInterval(() => stream.write('\n'), PING_MS)
    ping.unref()

    const close = () => {
      clearInterval(ping)
      live.delete(stream)
      for (const { id, notify } of listeners) MailboxService.arrivals.off(id, notify)
      release()
      stream.destroy()
    }
    // The client may already be gone while the lookup above ran.
    const res = ctx.response.response
    if (res.destroyed || res.writableEnded || res.socket?.destroyed) {
      close()
      return
    }
    ctx.response.response.once('close', close)
    ctx.response.header('Content-Type', 'text/plain; charset=utf-8')
    // Stops nginx from holding lines back.
    ctx.response.header('X-Accel-Buffering', 'no')
    stream.write('\n')
    ctx.response.stream(stream)
  }
}
