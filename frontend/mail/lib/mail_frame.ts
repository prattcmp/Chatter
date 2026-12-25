/**
 * Drawing an email's HTML (already cleaned on the server, see
 * app/services/mail/message_html.ts) in a sandboxed frame that runs no
 * scripts and loads nothing from elsewhere. The frame's page
 * (public/mail-frame.html) has a policy of its own: the app's own forbids
 * inline styles, which mail is full of.
 */
export const MAIL_FRAME = '/mail-frame.html'

/** Puts a message in a loaded frame. Links open in the browser, never in this app. */
export function fillMailFrame(frame: HTMLIFrameElement, styles: string, html: string) {
  const doc = frame.contentDocument
  if (!doc?.body) return null
  const style = doc.createElement('style')
  style.textContent = styles
  doc.head.querySelector('style')?.remove()
  doc.head.append(style)
  doc.body.innerHTML = html
  for (const link of doc.querySelectorAll('a[href], area[href]')) {
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noopener noreferrer')
  }
  return doc
}
