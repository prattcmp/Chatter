import net from 'node:net'
import { randomBytes } from 'node:crypto'
import type { Readable } from 'node:stream'
import config from '@adonisjs/core/services/config'
import type { HttpContext } from '@adonisjs/core/http'
import vine from '@vinejs/vine'
import { MOST_AT_ONCE, TUNNEL_PORTS } from '#shared/mail/tunnel/pipe'
import { mailServer } from '#services/mail/mail_connection'
import MailDeviceService from '#services/mail/mail_device_service'
import { BlockedAddressError } from '#services/public_net'

/** One person's at a time: a few mailboxes, each fetching and sending. */
const MOST_PER_PERSON = 8
const MOST_IN_ALL = 500
const CONNECT_MS = 15_000
/** Nobody came to listen. */
const UNUSED_MS = 30_000
const IDLE_MS = 3 * 60_000
const LIFE_MS = 30 * 60_000
const MOST_BYTES = 1024 * 1024 * 1024

type Tunnel = { userId: number; deviceId: number; socket: net.Socket; heard: boolean }

const tunnels = new Map<string, Tunnel>()
/** Being opened, by person. */
const opening: number[] = []

const openValidator = vine.create({
  host: vine
    .string()
    .trim()
    .maxLength(253)
    .regex(/^[a-z0-9.:_-]+$/i),
  port: vine.number(),
})

/**
 * Lets the website's page talk to a person's mail server, for Private
 * mailboxes other than Gmail and Microsoft 365: a browser can't open such a
 * connection, so this server does, and passes the bytes along
 * (shared/mail/tunnel/pipe.ts). They're encrypted between the page and the
 * mail server: this server sees which one it is, when and how much, but not
 * the password or any mail. Nothing that goes through is stored or logged.
 *
 * It can only be used by someone signed in, with the page's own short-lived
 * key, and only goes to mail servers' ports on public addresses (or as
 * EMAIL_PRIVATE_SERVERS says, like every other mail server). Off with
 * EMAIL_WEBSITE_TUNNEL=false. The README says how to take it out.
 */
export default class TunnelController {
  /** The website's page that's asking, or null once it has been answered. */
  private async device({ request, response }: HttpContext) {
    response.header('Cache-Control', 'no-store, no-transform')
    // So a proxy in front passes each part on as it comes.
    response.header('X-Accel-Buffering', 'no')
    const device = await MailDeviceService.fromRequest(request)
    if (!device?.website) {
      response.unauthorized({ error: 'This page is signed out.' })
      return null
    }
    if (!config.get('email.website.imap')) {
      response.notFound({ error: 'The website doesn’t reach this provider.' })
      return null
    }
    return device
  }

  private async tunnel(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return null
    const tunnel = tunnels.get(String(ctx.params.id))
    if (tunnel?.deviceId === device.id) return tunnel
    ctx.response.notFound({ error: 'That connection is closed.' })
    return null
  }

  async open(ctx: HttpContext) {
    const { request, response } = ctx
    const device = await this.device(ctx)
    if (!device) return
    const { host, port } = await request.validateUsing(openValidator)
    if (!TUNNEL_PORTS.includes(port))
      return response.badRequest({ error: 'Not a mail server’s port.' })
    const { id: deviceId, userId } = device
    const mine =
      [...tunnels.values()].filter((one) => one.userId === userId).length +
      opening.filter((one) => one === userId).length
    if (mine >= MOST_PER_PERSON || tunnels.size + opening.length >= MOST_IN_ALL) {
      return response.tooManyRequests({
        error: 'Too many connections to mail servers at once. Try again in a moment.',
      })
    }
    opening.push(userId)
    try {
      const socket = await connect(host, port)
      const id = randomBytes(24).toString('base64url')
      const tunnel = { userId, deviceId, socket, heard: false }
      tunnels.set(id, tunnel)
      this.limit(id, tunnel)
      return { id }
    } catch (error) {
      return response.status(502).send({ problem: problemOf(error as NodeJS.ErrnoException) })
    } finally {
      opening.splice(opening.indexOf(userId), 1)
    }
  }

  private limit(id: string, tunnel: Tunnel) {
    const { socket } = tunnel
    const begun = Date.now()
    const check = setInterval(() => {
      const age = Date.now() - begun
      const bytes = socket.bytesRead + socket.bytesWritten
      if (age > LIFE_MS || bytes > MOST_BYTES || (!tunnel.heard && age > UNUSED_MS)) {
        socket.destroy()
      }
    }, 5000)
    check.unref()
    socket.setTimeout(IDLE_MS, () => socket.destroy())
    socket.on('error', () => undefined)
    socket.on('close', () => {
      clearInterval(check)
      tunnels.delete(id)
    })
  }

  /** What the mail server says, as it says it. Leaving closes the connection. */
  async hear(ctx: HttpContext) {
    const tunnel = await this.tunnel(ctx)
    if (!tunnel) return
    if (tunnel.heard) return ctx.response.conflict({ error: 'Someone is listening already.' })
    tunnel.heard = true
    ctx.response.header('Content-Type', 'application/octet-stream')
    // Cut off, it wouldn't say so itself.
    tunnel.socket.once('close', () => ctx.response.response.end())
    ctx.response.stream(tunnel.socket)
  }

  /** What the page says. Answered once it's on its way, so the next part can follow. */
  async say(ctx: HttpContext) {
    const tunnel = await this.tunnel(ctx)
    if (!tunnel) return
    const bytes = await read(ctx.request.request, MOST_AT_ONCE)
    if (!bytes) return ctx.response.status(413).send({ error: 'That’s too much at once.' })
    const { socket } = tunnel
    const went = await new Promise<boolean>((resolve) =>
      socket.write(bytes, (error) => resolve(!error))
    )
    if (!went) return ctx.response.status(410).send({ error: 'That connection is closed.' })
    return { ok: true }
  }

  /** The mail server may have hung up first: that's fine too. */
  async close(ctx: HttpContext) {
    const device = await this.device(ctx)
    if (!device) return
    const tunnel = tunnels.get(String(ctx.params.id))
    if (tunnel?.deviceId === device.id) tunnel.socket.destroySoon()
    return { ok: true }
  }
}

async function connect(host: string, port: number) {
  const { address } = await mailServer(host)
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host: address, port, noDelay: true })
    const timer = setTimeout(
      () => socket.destroy(Object.assign(new Error('Timed out'), { code: 'ETIMEDOUT' })),
      CONNECT_MS
    )
    socket.once('error', reject)
    socket.once('close', () => clearTimeout(timer))
    socket.once('connect', () => {
      clearTimeout(timer)
      socket.off('error', reject)
      resolve(socket)
    })
  })
}

/** For the page to put in words (shared/mail/device/host.ts). */
function problemOf(error: NodeJS.ErrnoException) {
  const code = error.code ?? ''
  if (code === 'ETIMEDOUT') return 'timeout'
  return error instanceof BlockedAddressError || /ENOTFOUND|EAI_AGAIN|ENODATA/.test(code)
    ? 'address'
    : 'refused'
}

async function read(body: Readable, limit: number) {
  const parts: Buffer[] = []
  let size = 0
  for await (const part of body as AsyncIterable<Buffer>) {
    size += part.length
    if (size > limit) return null
    parts.push(part)
  }
  return Buffer.concat(parts)
}
