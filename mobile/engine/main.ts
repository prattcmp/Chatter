/**
 * The iPhone app's mail engine: the shared code that fetches and sends mail
 * (shared/mail/device), on what Swift gives it (native.ts). Built into one
 * script by `pnpm mobile:sync`, and run by MailEngine.swift, which calls
 * `runMail` with a job as JSON.
 */
import { whole } from './polyfill.js'
import { Engine } from '../../shared/mail/device/engine.js'
import {
  type Host,
  MailServerError,
  type MailServerErrorKind,
  type Socket,
} from '../../shared/mail/device/host.js'
import type { MailJob } from '../../shared/mail/device/jobs.js'
import type { OAuthApps } from '../../shared/mail/device/oauth.js'
import { FileLog, type LogFile } from '../../shared/mail/vault/log_store.js'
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

const post = (operation: string, body: string) =>
  new Promise<{ status: number; body: string }>((resolve, reject) =>
    native.post(operation, body, (problem, status, text) =>
      problem ? reject(new Error(problem)) : resolve({ status, body: text })
    )
  )

const written = (there: boolean) => {
  if (!there) throw new Error('This iPhone couldn’t save your mail. It may be full.')
}
const file: LogFile = {
  read: async () => native.readLog(),
  append: async (bytes) => written(native.appendLog(whole(bytes))),
  write: async (bytes) => written(native.writeLog(bytes && whole(bytes))),
}

const engine = new Engine(host, post, new FileLog(file))

/** `done` gets what went wrong, in words, or the job's result as JSON and any new refresh token. */
function runMail(
  job: string,
  apps: string,
  done: (problem: string | null, result: string | null, refreshToken: string | null) => void
) {
  engine.run(JSON.parse(apps) as OAuthApps, JSON.parse(job) as MailJob).then(
    ({ result, refreshToken }) => done(null, JSON.stringify(result), refreshToken),
    (error: Error) => done(error.message, null, null)
  )
}

Object.assign(globalThis, { runMail })
