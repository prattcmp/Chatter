/** Files the server sends, for people to keep. */
import { ApiError, OfflineError, apiUrl, authHeaders, bundled, keepSession } from '~/lib/http'
import { saveFile } from '~/lib/images'

/** A big file over a slow connection. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000

/** A file from the server, fetched with the app's own session. With a `body`, it's asked for by POST. */
export async function fetchFile(path: string, body?: object) {
  const session = await authHeaders().catch(() => {
    throw new OfflineError()
  })
  const response = await fetch(apiUrl(path), {
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    headers: {
      ...session,
      ...(body && { 'Accept': 'application/json', 'Content-Type': 'application/json' }),
    },
    credentials: bundled ? 'omit' : 'same-origin',
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  }).catch(() => {
    throw new OfflineError()
  })
  await keepSession(response, session)
  if (!response.ok) {
    throw new ApiError(response.status, await response.json().catch(() => null))
  }
  return response.blob()
}

/**
 * Fetches a file with the app's own session (the iOS app has no cookie for a
 * plain link) and hands it over: the share sheet on a phone, else a download.
 */
export async function download(path: string, filename: string) {
  const blob = await fetchFile(path)
  await saveFile(new File([blob], filename, { type: blob.type || 'application/octet-stream' }))
}
