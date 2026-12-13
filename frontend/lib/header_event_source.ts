/**
 * The parts of EventSource that Transmit uses (open, message and error
 * events, close, reconnecting on its own), over fetch, so the request can
 * carry headers. The iOS app needs that for its session (lib/http.ts);
 * browsers use the real EventSource.
 */
const RETRY_MS = 3000

export class HeaderEventSource extends EventTarget {
  #controller: AbortController | null = null
  #closed = false

  constructor(
    readonly url: string | URL,
    private headers: () => Record<string, string>
  ) {
    super()
    void this.#connect()
  }

  close() {
    this.#closed = true
    this.#controller?.abort()
  }

  async #connect() {
    while (!this.#closed) {
      this.#controller = new AbortController()
      try {
        const response = await fetch(this.url, {
          headers: { Accept: 'text/event-stream', ...this.headers() },
          credentials: 'omit',
          cache: 'no-store',
          signal: this.#controller.signal,
        })
        if (!response.ok || !response.body) throw new Error(`Stream failed (${response.status})`)
        this.dispatchEvent(new Event('open'))
        await this.#read(response.body)
      } catch {
        if (this.#closed) return
      }
      this.dispatchEvent(new Event('error'))
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }

  /** Server-sent events: `data:` lines, one event per blank line. */
  async #read(body: NonNullable<Response['body']>) {
    const reader = body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let data: string[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += value
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (line === '') {
          if (data.length)
            this.dispatchEvent(new MessageEvent('message', { data: data.join('\n') }))
          data = []
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        }
      }
    }
  }
}
