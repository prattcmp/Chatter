/**
 * Small JSON client for the chat / E2EE endpoints. Adds the CSRF header
 * (from Shield's XSRF-TOKEN cookie) and this browser's device id.
 */
export const UNREACHABLE = "Can't reach Chatter. Check your connection and try again."
export const SERVER_TROUBLE = 'Chatter is having trouble right now. Try again in a moment.'

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: any
  ) {
    super(
      body?.error ??
        (status >= 500
          ? SERVER_TROUBLE
          : (body?.errors?.[0]?.message ?? `Request failed (${status})`))
    )
  }
}

let deviceId: string | null = null

export function setDeviceId(id: string | null) {
  deviceId = id
}

function xsrfToken() {
  const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : null
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const token = xsrfToken()
  if (token) headers['X-XSRF-TOKEN'] = token
  if (deviceId) headers['X-Chatter-Device'] = deviceId

  const response = await fetch(url, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    throw new Error(UNREACHABLE)
  })
  // A proxy's error page isn't JSON.
  if (!response.ok) throw new ApiError(response.status, await response.json().catch(() => null))
  const text = await response.text()
  return (text ? JSON.parse(text) : null) as T
}

export { xsrfToken }
