/**
 * The desktop app (desktop/): an Electron shell around a bundled copy of
 * this frontend, like the iOS app. `desktop` is what its preload script
 * offers the page (desktop/src/preload.ts), or null everywhere else.
 */
export const desktop = (typeof window === 'undefined' ? null : window.chatterDesktop) ?? null

/** The sign-in waiting for the browser, if any: gets its token, or null when given up on. */
let waiting: ((token: string | null) => void) | null = null

/** How long the browser may take before a sign-in there is given up on. */
const SIGN_IN_WAIT_MS = 10 * 60_000

/**
 * Runs a social sign-in in the browser. Resolves with the token it hands
 * back, or null if another one was started or none came.
 */
export async function signInWithBrowser(url: string) {
  const token = nextBrowserToken()
  const port = await handbackPort()
  const withPort = new URL(url)
  if (port) withPort.searchParams.set('handback', String(port))
  if (!(await desktop!.startSignIn(withPort.toString())))
    throw new Error("Couldn't open the browser")
  return token
}

/**
 * A port on 127.0.0.1 where the app takes the token back (desktop/src/
 * handback.ts), to send with the request that starts a flow; null from
 * older builds, which come back by a chatter:// link instead. The token
 * comes through nextBrowserToken either way.
 */
export async function handbackPort() {
  return (await desktop?.listenForHandback?.().catch(() => null)) ?? null
}

/**
 * The token the browser will hand back next (a chatter:// link to
 * /auth/app-callback), or null if another wait starts or none comes. For
 * flows whose page is opened another way (connecting a mail account).
 */
export function nextBrowserToken() {
  waiting?.(null)
  return new Promise<string | null>((resolve) => {
    waiting = resolve
    setTimeout(() => {
      // Or it would take the token of an emailed link used later.
      if (waiting === resolve) waiting = null
      resolve(null)
    }, SIGN_IN_WAIT_MS)
  })
}

/**
 * Gives up on a sign-in started in the browser: an emailed link was asked
 * for instead, so the next token is that one's.
 */
export function giveUpOnBrowser() {
  waiting?.(null)
  waiting = null
}

/* ------------------------- Sign-in links from email ------------------------ */

/**
 * The verifier behind the challenge sent with an emailed sign-in link. The
 * link opens in the browser, which signs in and then opens this app with a
 * token (MagicLinkController); the token is redeemed with this verifier,
 * which never leaves the app. Kept until a token uses it up (localStorage),
 * so quitting the app while waiting for the email doesn't lose it: the link
 * then opens the app again. Without the token it's good for nothing.
 */
const EMAIL_VERIFIER_KEY = 'chatter.email-link-verifier'

function emailVerifier(create: boolean) {
  try {
    const kept = localStorage.getItem(EMAIL_VERIFIER_KEY)
    if (kept || !create) return kept
    const bytes = crypto.getRandomValues(new Uint8Array(32))
    const verifier = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    localStorage.setItem(EMAIL_VERIFIER_KEY, verifier)
    return verifier
  } catch {
    return null
  }
}

/**
 * The challenge to send with a request for an emailed sign-in link (the
 * form's app_challenge), or '' outside the desktop app. The same one for
 * every resend, until a link is used.
 */
export async function emailLinkChallenge() {
  if (!desktop) return ''
  const verifier = emailVerifier(true)
  if (!verifier) return ''
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/**
 * The port to send along (the form's app_handback) where a chatter:// link
 * can't reach this app; null everywhere else.
 */
export async function emailLinkPort() {
  return (await desktop?.listenForEmailLink?.().catch(() => null)) ?? null
}

/** A token the browser handed over for an emailed link: signs this app in. */
async function redeemEmailLink(token: string) {
  const verifier = emailVerifier(false)
  if (!verifier) return
  try {
    localStorage.removeItem(EMAIL_VERIFIER_KEY)
  } catch {}
  const { send } = await import('~/components/navigation')
  // The "Keep me signed in" choice came with the request for the link.
  await send('POST', '/auth/app-handoff', { token, verifier })
}

/**
 * Starts once, after the first page: what the menu and the other windows
 * ask of the main window.
 */
export async function setUpDesktopApp() {
  if (!desktop) return
  desktop.onSignIn((token) => {
    // A social sign-in this app started, else an emailed link opened in the browser.
    if (waiting) waiting(token)
    else void redeemEmailLink(token)
    waiting = null
  })
  const { router } = await import('~/router')
  // The menu's commands are for the main window; a mail window has no tabs.
  if (router.currentRoute.value.meta.window) return
  desktop.onNavigate((path) => void router.push(path))

  const { update } = await import('~/lib/update')
  desktop.onUpdate?.((found) => (update.value = found))

  const { areas, placeOf, reselect } = await import('~/lib/areas')
  const { appState } = await import('~/lib/app_state')
  desktop.onCommand(async (command) => {
    if (!appState.user) return
    const area = areas.find(({ id }) => command === `tab-${id}`)
    if (area) {
      const here = router.currentRoute.value.path
      if (here === area.root || here.startsWith(`${area.root}/`)) reselect(area)
      else await router.push(placeOf(area))
    } else if (command === 'new-email') {
      await router.push('/mail/compose')
    } else if (command === 'new-event') {
      if (!router.currentRoute.value.path.startsWith('/calendar')) await router.push('/calendar')
      const { openNewEvent } = await import('~/calendar/lib/editor')
      openNewEvent()
    }
  })
}
