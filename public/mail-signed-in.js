/* See mail-signed-in.html. Out of the address first, so it isn't left in the history. */
const answer = location.hash.slice(1)
history.replaceState(null, '', location.pathname)
const channel = new BroadcastChannel('chatter-mail-sign-in')
channel.postMessage(answer)
channel.close()
window.close()
