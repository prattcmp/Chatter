/**
 * Requests that local mail mode let in with the desktop app's token
 * (middleware/local_mail_gate_middleware.ts). Kept free of app services so
 * config files can ask (config/shield.ts skips CSRF for them: the token is
 * never sent on its own, as a cookie is, so a forged request can't carry it).
 */
const verified = new WeakSet<object>()

export function markLocalMailRequest(request: object) {
  verified.add(request)
}

export function isLocalMailRequest(request: object) {
  return verified.has(request)
}
