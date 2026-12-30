/**
 * The parts of EventSource that Transmit uses (open, message and error
 * events, close, reconnecting on its own), over fetch, so the request can
 * carry headers. The iOS app needs that for its session (lib/http.ts);
 * browsers use the real EventSource.
 */
const RETRY_MS = 3000
/**
 * Transmit pings every 30s (config/transmit.ts): this long without a word,
 * the connection died silently (as after iOS suspends the app). Reconnect.
 */
const IDLE_MS = 75_000

export class HeaderEventSource extends EventTarget {
  #controller: AbortController | null = null
  #closed = false

  constructor(
    readonly url: string | URL,
    private headers: () => Promise<Record<string, string>>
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
      // Its reply can't bring cookies, so it waits for a session that's there.
      const headers = await this.headers().catch(() => null)
      if (this.#closed) return
      const controller = new AbortController()
      this.#controller = controller
      let timer: ReturnType<typeof setTimeout> | undefined
      const heard = () => {
        clearTimeout(timer)
        timer = setTimeout(() => controller.abort(), IDLE_MS)
      }
      heard()
      try {
        if (!headers) throw new Error('No session to connect with yet')
        const response = await fetch(this.url, {
          headers: { Accept: 'text/event-stream', ...headers },
          credentials: 'omit',
          cache: 'no-store',
          signal: controller.signal,
        })
        if (!response.ok || !response.body) throw new Error(`Stream failed (${response.status})`)
        this.dispatchEvent(new Event('open'))
        await this.#read(response.body, heard)
      } catch {
        if (this.#closed) return
      } finally {
        clearTimeout(timer)
      }
      this.dispatchEvent(new Event('error'))
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
    }
  }

  /** Server-sent events: `data:` lines, one event per blank line. */
  async #read(body: NonNullable<Response['body']>, heard: () => void) {
    const reader = body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let data: string[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      heard()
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
