/**
 * Fitting an email's HTML to the width it's shown at, so all of it can be
 * read with nothing in it to scroll. Most mail is laid out for a computer:
 * tables of a fixed width, one inside the other, which on a phone would run
 * off the side.
 *
 * Mail that fits is left as it was designed. In mail that doesn't, only as
 * much changes as is needed: first what's wider than the screen gets
 * narrower, then columns beside each other, then long lines and addresses
 * break. What still doesn't fit is drawn smaller as a whole.
 */

/**
 * Goes with `fitMail`. The frame never scrolls: it's as tall as the mail, so
 * "as tall as the screen" (vh) can't mean anything in it, and is left out.
 * Words in a table stay whole until there's no other way.
 */
export const FIT_STYLES = `
  html{overflow:hidden;-webkit-text-size-adjust:100%;text-size-adjust:100%}
  body{display:flow-root;position:relative;box-sizing:border-box;transform-origin:0 0;overflow-wrap:anywhere}
  [style*="vh"]{height:auto!important;min-height:0!important;max-height:none!important}
  td,th{overflow-wrap:break-word}
  body.break-lines *{overflow-wrap:anywhere!important}
  body.break-lines :is([nowrap],[style*="nowrap"]){white-space:normal!important}
  body.break-lines pre{white-space:pre-wrap!important}`

/** Fits the mail in its frame, and says how tall the frame has to be to show all of it. */
export function fitMail(doc: Document) {
  const { body } = doc
  // From the start: the frame may be wider or narrower than last time.
  body.style.width = body.style.transform = body.style.marginBottom = ''
  body.classList.remove('break-lines')

  const room = doc.documentElement.clientWidth
  // Not on screen (yet): there's nothing to fit it to.
  if (!room) return 0
  const fits = () => body.scrollWidth <= room + 1

  if (!fits()) narrow(body, room)
  if (!fits()) narrow(body, room / 4)
  if (!fits()) body.classList.add('break-lines')

  let scale = 1
  if (!fits()) {
    // The body's own padding is kept on the right too.
    const width = body.scrollWidth + Number.parseFloat(getComputedStyle(body).paddingRight)
    scale = room / width
    body.style.width = `${width}px`
    body.style.transform = `scale(${scale})`
  }
  // All that's in it, also what's placed outside the body's own box.
  const height = body.scrollHeight
  // Drawn smaller, it still takes up its full height: the rest is given back.
  if (scale < 1) body.style.marginBottom = `${height * scale - height}px`
  return Math.ceil(height * scale)
}

/**
 * What has a fixed width over `limit` may get narrower, but never wider than
 * it was: with room again (a phone turned on its side), it's as designed.
 */
function narrow(body: HTMLElement, limit: number) {
  for (const element of body.querySelectorAll<HTMLElement>('[width],[style*="width"],[nowrap]')) {
    const { style } = element
    if ((pixels(style.minWidth) ?? 0) > limit) style.minWidth = '0'

    const width = pixels(style.width) ?? pixels(element.getAttribute('width'))
    const most = pixels(style.maxWidth)
    if (element.tagName === 'IMG') {
      if (Math.max(width ?? 0, most ?? 0) <= limit) continue
      style.maxWidth = most ? `min(100%, ${most}px)` : '100%'
      style.height = 'auto'
      continue
    }
    if (!width || width <= limit) continue
    // A table is only as wide as what's in it, unless told to fill the space.
    style.width = element.tagName === 'TABLE' ? '100%' : 'auto'
    style.maxWidth = `${Math.min(width, most ?? width)}px`
    if (element.tagName === 'TABLE') style.tableLayout = 'auto'
    // On a cell with a width, this keeps it that wide.
    element.removeAttribute('nowrap')
  }
}

/** A width in px ("600", "600px"), or null if it's anything else ("100%"). */
function pixels(width: string | null) {
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(width ?? '')
  return match ? Number(match[1]) : null
}
