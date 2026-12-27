/**
 * What the iPhone app gives the mail engine (MailEngine.swift): the few things
 * JavaScript can't do by itself. The engine runs in a JavaScriptCore context
 * of its own, not in the app's page, so it works while the app is closed, and
 * nothing on the page can reach a mailbox's sign-in.
 *
 * Everything that takes time answers through `done`, whose first argument is
 * what went wrong (for sockets, a MailServerErrorKind), or null.
 */
export type Native = {
  connect(
    host: string,
    port: number,
    secure: boolean,
    timeoutMs: number,
    done: (problem: string | null, socket: number) => void
  ): void
  /** `bytes` is null once the server has closed. */
  read(
    socket: number,
    timeoutMs: number,
    done: (problem: string | null, bytes: Uint8Array | null) => void
  ): void
  write(socket: number, bytes: Uint8Array, done: (problem: string | null) => void): void
  startTls(socket: number, done: (problem: string | null) => void): void
  close(socket: number): void
  /** Text in an IANA character set; null for one it doesn't know. */
  decode(bytes: Uint8Array, charset: string): string | null
  /**
   * POST /m/<operation> at the Chatter server, with nothing that says who's
   * asking: no key, no cookies. `body` is JSON.
   */
  post(
    operation: string,
    body: string,
    done: (problem: string | null, status: number, body: string) => void
  ): void
  /** This phone's copy of the vault: one file, sealed by the engine. */
  readLog(): Uint8Array | null
  /** These two answer whether it's written. */
  appendLog(bytes: Uint8Array): boolean
  /** Anew, or as it was. Null: it goes. */
  writeLog(bytes: Uint8Array | null): boolean
  /** An HTTPS POST of a form, to Google's or Microsoft's sign-in only. */
  postForm(
    url: string,
    form: string,
    done: (problem: string | null, status: number, body: string) => void
  ): void
  /** JSON to Gmail's or Microsoft's own service, and to no other. `body` is JSON. */
  api(
    method: string,
    url: string,
    token: string,
    body: string | null,
    done: (problem: string | null, status: number, body: string) => void
  ): void
  random(length: number): Uint8Array
  /** AES-256-GCM: ciphertext, then the 16-byte tag. */
  seal(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, ad: Uint8Array): Uint8Array
  /** The other way round. Null: it isn't what was sealed. */
  open(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array, ad: Uint8Array): Uint8Array | null
}

/** Set on the context before the engine's script runs. */
export const native = (globalThis as unknown as { native: Native }).native
