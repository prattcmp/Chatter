/**
 * Finds out when a newer version of the app is on the repository's Releases
 * page (README, "Releasing the desktop app"), for the banner at the top of the
 * main window (frontend/components/update_banner.vue). It only looks: people
 * download the new version and install it over this one themselves.
 *
 * Kept apart from main.ts so it can be tested without Electron
 * (src/updates.test.ts).
 */

const REPOSITORY = 'prattcmp/Chatter'

/**
 * The whole list, not `releases/latest`: GitHub leaves releases marked as a
 * pre-release out of that one, and Chatter's can be. Drafts are never listed.
 */
export const RELEASES_URL = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=30`

/** GitHub answers 60 requests an hour from one address, which people can share. */
export const CHECK_EVERY_MS = 6 * 60 * 60_000
/** After a check that failed: offline, or GitHub refused. */
export const RETRY_AFTER_MS = 30 * 60_000
const TIMEOUT_MS = 15_000

/** A newer version, and the page to download it from. */
export type Update = { version: string; url: string }

/** This copy of the app: what it is and what it runs on (as process.platform and process.arch). */
export type Installed = { version: string; platform: string; arch: string }

/** Three numbers, as the release workflow asks for ("v0.2.0" as a tag), or null. */
function numbers(version: unknown) {
  const match = typeof version === 'string' && /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version)
  return match ? match.slice(1).map(Number) : null
}

function isNewer(a: number[], b: number[]) {
  const at = a.findIndex((number, i) => number !== b[i])
  return at !== -1 && a[at] > b[at]
}

/** How electron-builder.yml names each system in an installer's file name. */
const SYSTEMS: Record<string, string> = { darwin: 'mac', win32: 'windows', linux: 'linux' }

/**
 * The newest release that's newer than this app and has an installer for this
 * kind of computer, or null. `releases` is GitHub's answer; only version
 * numbers are taken from it, never an address.
 */
export function newestUpdate(releases: unknown, installed: Installed): Update | null {
  if (!Array.isArray(releases)) throw new Error('Not a list of releases')
  let newest = numbers(installed.version)
  if (!newest) return null
  const installer = `-${SYSTEMS[installed.platform]}-${installed.arch}.`
  let update: Update | null = null
  for (const release of releases) {
    const found = numbers(release?.tag_name)
    if (!found || release.draft || !isNewer(found, newest)) continue
    const files: { name?: unknown }[] = Array.isArray(release.assets) ? release.assets : []
    if (!files.some(({ name }) => typeof name === 'string' && name.includes(installer))) continue
    newest = found
    const version = found.join('.')
    update = {
      version,
      url: `https://github.com/${REPOSITORY}/releases/tag/${encodeURIComponent(release.tag_name)}`,
    }
  }
  return update
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/** Asks GitHub. Throws when it can't be reached or says no. */
export async function checkForUpdate(fetch: Fetch, installed: Installed) {
  const response = await fetch(RELEASES_URL, {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
  return newestUpdate(await response.json(), installed)
}

/**
 * Checks now and then every few hours, as the app can stay open for weeks.
 * `tell` hears the answer each time; a check that fails says nothing, so what
 * was found before stays. Returns a function that stops it.
 */
export function watchForUpdates(
  check: () => Promise<Update | null>,
  tell: (update: Update | null) => void
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const look = async () => {
    let next = CHECK_EVERY_MS
    try {
      const update = await check()
      if (!stopped) tell(update)
    } catch {
      next = RETRY_AFTER_MS
    }
    if (!stopped) timer = setTimeout(look, next)
  }
  void look()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
