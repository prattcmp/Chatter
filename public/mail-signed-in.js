/* See mail-signed-in.html. Out of the address first, so it isn't left in the history. */
const answer = location.hash.slice(1)
history.replaceState(null, '', location.pathname)

/*
 * A window: hand the answer to the tab that opened it, and close. A whole tab
 * that went to the provider's page itself (the window was blocked) kept what
 * it was doing in its own storage (frontend/mail/lib/website_mail.ts): the
 * answer goes there, and the tab goes back to where it was in Chatter.
 */
const AWAY = 'chatter:mail-sign-in'
let back = null
try {
  const away = JSON.parse(sessionStorage.getItem(AWAY) ?? 'null')
  const ours = away && new URLSearchParams(answer).get('state') === away.state
  // Only a path in Chatter: never another site.
  if (ours && /^\/(?![/\\])/.test(away.back)) {
    sessionStorage.setItem(AWAY, JSON.stringify({ ...away, answer }))
    back = away.back
  }
} catch {
  back = null
}

if (back) location.replace(back)
else {
  const channel = new BroadcastChannel('chatter-mail-sign-in')
  channel.postMessage(answer)
  channel.close()
  window.close()
}
