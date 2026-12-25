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
  waiting?.(null)
  const token = new Promise<string | null>((resolve) => {
    waiting = resolve
    setTimeout(() => resolve(null), SIGN_IN_WAIT_MS)
  })
  if (!(await desktop!.startSignIn(url))) throw new Error("Couldn't open the browser")
  return token
}

/**
 * Starts once, after the first page: what the menu and the other windows
 * ask of the main window.
 */
export async function setUpDesktopApp() {
  if (!desktop) return
  desktop.onSignIn((token) => {
    waiting?.(token)
    waiting = null
  })
  const { router } = await import('~/router')
  // The menu's commands are for the main window; a mail window has no tabs.
  if (router.currentRoute.value.meta.window) return
  desktop.onNavigate((path) => void router.push(path))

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
      await router.push('/mail/inbox/compose')
    } else if (command === 'new-event') {
      if (!router.currentRoute.value.path.startsWith('/calendar')) await router.push('/calendar')
      const { openNewEvent } = await import('~/calendar/lib/editor')
      openNewEvent()
    }
  })
}
