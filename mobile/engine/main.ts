/**
 * The iPhone app's mail engine: the shared code that fetches and sends mail
 * (shared/mail/device), on what Swift gives it (native.ts). Built into one
 * script by `pnpm mobile:sync`, and run by MailEngine.swift, which calls
 * `runMail` with a job as JSON.
 */
import './polyfill.js'
import type { Chatter } from '../../shared/mail/device/courier_api.js'
import {
  type Host,
  MailServerError,
  type MailServerErrorKind,
  type Socket,
} from '../../shared/mail/device/host.js'
import { type MailJob, runMailJob } from '../../shared/mail/device/jobs.js'
import type { OAuthApps } from '../../shared/mail/device/oauth.js'
import { native } from './native.js'

const failure = (kind: string) => new MailServerError(kind as MailServerErrorKind)

class NativeSocket implements Socket {
  private id: number

  constructor(id: number) {
    this.id = id
  }

  read(timeoutMs: number) {
    return new Promise<Uint8Array | null>((resolve, reject) =>
      native.read(this.id, timeoutMs, (problem, bytes) =>
        problem ? reject(failure(problem)) : resolve(bytes)
      )
    )
  }

  write(bytes: Uint8Array) {
    return new Promise<void>((resolve, reject) =>
      native.write(this.id, whole(bytes), (problem) =>
        problem ? reject(failure(problem)) : resolve()
      )
    )
  }

  startTls() {
    return new Promise<void>((resolve, reject) =>
      native.startTls(this.id, (problem) => (problem ? reject(failure(problem)) : resolve()))
    )
  }

  close() {
    native.close(this.id)
  }
}

/** Swift takes an array's buffer from its start: a view into a larger one is copied out. */
const whole = (bytes: Uint8Array) =>
  bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()

const host: Host = {
  connect: ({ host: name, port, secure }, timeoutMs) =>
    new Promise((resolve, reject) =>
      native.connect(name, port, secure, timeoutMs, (problem, id) =>
        problem ? reject(failure(problem)) : resolve(new NativeSocket(id))
      )
    ),
  postForm: (url, form) =>
    new Promise((resolve, reject) =>
      native.postForm(url, form, (problem, status, body) =>
        problem ? reject(failure(problem)) : resolve({ status, body })
      )
    ),
  api: (method, url, token, body) =>
    new Promise((resolve, reject) =>
      native.api(method, url, token, body, (problem, status, text) =>
        problem ? reject(failure(problem)) : resolve({ status, body: text })
      )
    ),
  decode: (bytes, charset) =>
    native.decode(whole(bytes), charset) ?? native.decode(whole(bytes), 'windows-1252') ?? '',
}

const answer =
  (resolve: (reply: { status: number; body: unknown }) => void, reject: (error: Error) => void) =>
  (problem: string | null, status: number, text: string) => {
    if (problem) return reject(new Error('Chatter didn’t answer. Try again in a moment.'))
    let body: unknown = null
    try {
      body = JSON.parse(text)
    } catch {
      // A page from something in between: its status says enough.
    }
    resolve({ status, body })
  }

const chatter: Chatter = {
  request: (method, path, body) =>
    new Promise((resolve, reject) =>
      native.request(
        method,
        path,
        body === undefined ? null : JSON.stringify(body),
        answer(resolve, reject)
      )
    ),
  upload: (path, bytes) =>
    new Promise((resolve, reject) => native.upload(path, whole(bytes), answer(resolve, reject))),
}

/** `done` gets what went wrong, in words, or the job's result as JSON and any new refresh token. */
function runMail(
  job: string,
  apps: string,
  done: (problem: string | null, result: string | null, refreshToken: string | null) => void
) {
  runMailJob(host, chatter, JSON.parse(apps) as OAuthApps, JSON.parse(job) as MailJob).then(
    ({ result, refreshToken }) => done(null, JSON.stringify(result), refreshToken),
    (error: Error) => done(error.message, null, null)
  )
}

Object.assign(globalThis, { runMail })
