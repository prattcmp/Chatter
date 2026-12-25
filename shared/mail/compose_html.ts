/**
 * What you write in Chatter is formatted text (bold, italics, lists,
 * quotes, links), kept as a small, safe set of HTML. Shared by the server
 * (which cleans and sends it, app/services/message_html.ts) and the app
 * (the editor, frontend/components/rich_editor.vue).
 *
 * The signature sits in its own block (data-signature), so choosing
 * another From can swap it; quoted replies are <blockquote>s.
 */

/** The only tags a written message may contain. */
export const COMPOSE_TAGS = [
  'p',
  'div',
  'br',
  'b',
  'strong',
  'i',
  'em',
  'u',
  's',
  'strike',
  'a',
  'ul',
  'ol',
  'li',
  'blockquote',
] as const

export function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** One line of text: escaped, with its web addresses as links. */
function lineHtml(line: string) {
  return line
    .split(/(https?:\/\/[^\s<>"')\]]+)/g)
    .map((part, index) =>
      index % 2 === 1 ? `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>` : escapeHtml(part)
    )
    .join('')
}

/** Starts of what follows a signature: a quoted reply or a forwarded message. */
const AFTER_SIGNATURE = /^(On .+ wrote:|-{5,} Forwarded message)/

/**
 * Plain text as the editor's HTML: lines and blank lines kept, "> " lines
 * as quotes (nested by how many ">"), and a "-- " signature in its block.
 */
export function textToComposedHtml(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let depth = 0
  let inSignature = false

  const closeQuotes = (to: number) => {
    while (depth > to) {
      out.push('</blockquote>')
      depth--
    }
  }

  for (const raw of lines) {
    const match = raw.match(/^((?:>\s?)+)/)
    const level = match ? (match[1].match(/>/g) ?? []).length : 0
    const line = match ? raw.slice(match[1].length) : raw

    if (level === 0 && inSignature && AFTER_SIGNATURE.test(line)) {
      out.push('</div>')
      inSignature = false
    }
    if (level > 0 && inSignature) {
      out.push('</div>')
      inSignature = false
    }
    if (level < depth) closeQuotes(level)
    while (depth < level) {
      out.push('<blockquote>')
      depth++
    }
    if (level === 0 && raw === '-- ' && !inSignature) {
      out.push('<div data-signature="">')
      inSignature = true
      out.push('<div>-- </div>')
      continue
    }
    out.push(line ? `<div>${lineHtml(line)}</div>` : '<div><br></div>')
  }
  closeQuotes(0)
  if (inSignature) out.push('</div>')
  return out.join('')
}

/** A signature as its editor block (empty for none). */
export function signatureHtml(signature: string | null | undefined) {
  const text = signature?.trim()
  if (!text) return ''
  return `<div data-signature=""><div>-- </div>${text
    .split(/\r?\n/)
    .map((line) => (line ? `<div>${lineHtml(line)}</div>` : '<div><br></div>'))
    .join('')}</div>`
}

/** Whether formatted text has anything in it besides its signature and quotes. */
export function isEmptyComposition(html: string) {
  const text = html
    .replace(/<div data-signature="">[\s\S]*$/i, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .trim()
  return !text
}
