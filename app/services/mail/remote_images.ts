import { safeFetch } from '#services/mail/safe_fetch'

/**
 * Pictures from elsewhere, for a message whose pictures you chose to show.
 * The server fetches them and they're put into the message as data: URLs:
 * the app still loads nothing from elsewhere (its frame's policy stays the
 * same), and the sender sees the server's address rather than your
 * device's, as with Gmail's image proxy. They still learn the message was
 * opened, which is why it's your choice.
 */

const MAX_IMAGES = 60
const MAX_BYTES = 3 * 1024 * 1024
const MAX_TOTAL = 20 * 1024 * 1024
const AT_ONCE = 6
const TYPES = /^image\/(png|gif|jpe?g|webp|avif|bmp)$/i

/** Recently fetched pictures, so opening a message again doesn't fetch them again. */
const cache = new Map<string, { data: string | null; at: number }>()
const CACHE_ENTRIES = 300
const CACHE_MS = 15 * 60 * 1000

function remember(url: string, data: string | null) {
  cache.delete(url)
  cache.set(url, { data, at: Date.now() })
  while (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!)
}

async function fetchOne(url: string) {
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data
  let data: string | null = null
  try {
    const response = await safeFetch(url, {
      allowHttp: true,
      maxBytes: MAX_BYTES,
      timeoutMs: 6000,
      headers: { Accept: 'image/*' },
    })
    const type = response.contentType.split(';')[0].trim()
    if (response.status === 200 && TYPES.test(type) && response.body.length) {
      data = `data:${type.toLowerCase()};base64,${response.body.toString('base64')}`
    }
  } catch {
    // Left out, like a picture that won't load in a browser.
  }
  remember(url, data)
  return data
}

/** Fetches the pictures (a few at a time, within limits); missing ones are left out. */
export async function fetchRemoteImages(urls: string[]) {
  const found = new Map<string, string>()
  const queue = urls.slice(0, MAX_IMAGES)
  let total = 0
  async function worker() {
    while (queue.length) {
      const url = queue.shift()!
      const data = await fetchOne(url)
      if (!data || total + data.length > MAX_TOTAL * 1.4) continue
      total += data.length
      found.set(url, data)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return found
}

/** For tests. */
export function forgetRemoteImages() {
  cache.clear()
}
