/**
 * The apps' cookies for the server, as they keep them (frontend/lib/
 * session_jar.ts): every request sends them, and every reply brings them
 * back as they are after it.
 */
export type SessionJar = Record<string, string>

/**
 * The jar to keep after a reply. Requests overlap, so a reply can come after
 * another one changed the jar: it brings back the cookies it was asked with,
 * and keeping those as they are would undo the other's (a new "stay signed
 * in" token, say, and so the sign-in). Only what this reply changed counts,
 * and it only takes away a cookie that's still the one it was asked with.
 */
export function mergeJar(current: SessionJar, sent: SessionJar, received: SessionJar): SessionJar {
  const jar = { ...current }
  for (const [name, value] of Object.entries(received)) {
    if (value !== sent[name]) jar[name] = value
  }
  for (const name of Object.keys(sent)) {
    if (!(name in received) && jar[name] === sent[name]) delete jar[name]
  }
  return jar
}
