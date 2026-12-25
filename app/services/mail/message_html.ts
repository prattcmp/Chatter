import sanitizeHtml from 'sanitize-html'
import { COMPOSE_TAGS } from '#shared/mail/compose_html'

/**
 * HTML mail is untrusted: anyone can send it. Before the app shows a
 * message, its HTML goes through here: no scripts, forms, frames or event
 * handlers, and nothing loaded from elsewhere (remote images and styles
 * tell the sender when and where a message was opened). Pictures sent with
 * the message (cid:) are rewritten to their attachment's address.
 *
 * The app then draws the result in a sandboxed frame that runs no scripts
 * (frontend/components/message_body.vue), so this is the first of two walls.
 */
export function sanitizeMessageHtml(
  html: string,
  inlineImage: (cid: string) => string | null,
  /** Pictures from elsewhere that were fetched (shown on request) as data: URLs. */
  remoteImage: (url: string) => string | null = () => null
) {
  let blockedImages = 0
  const clean = sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      'img',
      'center',
      'font',
      'span',
      'del',
      'ins',
      'small',
      'big',
      'sub',
      'sup',
    ],
    allowedAttributes: {
      '*': ['style', 'align', 'valign', 'dir', 'lang', 'title', 'width', 'height', 'class'],
      'a': ['href', 'name', 'target', 'rel'],
      'img': ['src', 'alt'],
      'font': ['color', 'face', 'size'],
      'table': ['border', 'cellpadding', 'cellspacing', 'bgcolor'],
      'td': ['colspan', 'rowspan', 'bgcolor', 'nowrap'],
      'th': ['colspan', 'rowspan', 'bgcolor', 'nowrap'],
      'tr': ['bgcolor'],
      'ol': ['start', 'type'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['data', 'cid'] },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => ({
        tagName,
        attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' },
      }),
      img: (tagName, attribs) => {
        const src = attribs.src ?? ''
        if (src.toLowerCase().startsWith('cid:')) {
          const url = inlineImage(src.slice(4).replace(/^<|>$/g, ''))
          if (url) return { tagName, attribs: { ...attribs, src: url } }
        } else if (/^data:image\/(png|gif|jpe?g|webp);/i.test(src)) {
          return { tagName, attribs }
        } else if (/^https?:\/\//i.test(src)) {
          const url = remoteImage(src)
          if (url) return { tagName, attribs: { ...attribs, src: url } }
        }
        blockedImages++
        return { tagName, attribs: { alt: attribs.alt ?? '', src: '' } }
      },
    },
    exclusiveFilter: (frame) => frame.tag === 'img' && !frame.attribs.src,
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
  })
  return { html: stripUnsafeCss(clean), blockedImages }
}

/** The addresses of a message's pictures from elsewhere, in order, without repeats. */
export function remoteImageUrls(html: string) {
  const urls = new Set<string>()
  sanitizeHtml(html, {
    allowedTags: ['img'],
    allowedAttributes: { img: ['src'] },
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
    exclusiveFilter: (frame) => {
      const src = frame.attribs?.src ?? ''
      if (frame.tag === 'img' && /^https?:\/\//i.test(src)) urls.add(src)
      return false
    },
  })
  return [...urls]
}

/** Inline styles stay (they're most of a newsletter's look), minus anything that loads. */
function stripUnsafeCss(html: string) {
  return html.replace(/style="([^"]*)"/gi, (_match, css: string) => {
    const safe = css
      .split(';')
      .filter((rule) => !/url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding/i.test(rule))
      .join(';')
    return `style="${safe}"`
  })
}

/** The text of an HTML message, for previews and replies to HTML-only mail. */
export function htmlToText(html: string) {
  const text = sanitizeHtml(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|tr|h[1-6]|li|blockquote)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• '),
    { allowedTags: [], allowedAttributes: {}, nonTextTags: ['style', 'script', 'head', 'title'] }
  )
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function decodeEntities(text: string) {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, '&')
}

function escapeHtml(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Escapes a line and turns its web addresses into links. */
function lineToHtml(line: string) {
  return line
    .split(/(https?:\/\/[^\s<>"')\]]+)/g)
    .map((part, index) =>
      index % 2 === 1 ? `<a href="${escapeHtml(part)}">${escapeHtml(part)}</a>` : escapeHtml(part)
    )
    .join('')
}

/**
 * The HTML half of a message written in the app (which composes plain
 * text): paragraphs and line breaks kept, quoted lines as a quote.
 */
export function textToHtml(text: string) {
  const lines = text.split(/\r?\n/)
  const out: string[] = []
  let quoted: string[] = []
  const flush = () => {
    if (!quoted.length) return
    out.push(
      `<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${quoted.join('<br>')}</blockquote>`
    )
    quoted = []
  }
  for (const line of lines) {
    if (line.startsWith('>')) {
      quoted.push(lineToHtml(line.replace(/^>\s?/, '')))
    } else {
      flush()
      out.push(`${lineToHtml(line)}<br>`)
    }
  }
  flush()
  return `<div style="font-family:sans-serif;font-size:14px;line-height:1.5">${out.join('\n')}</div>`
}

/** The first line or so of a message, for the list. */
export function snippetOf(text: string) {
  return text
    .split('\n')
    .filter((line) => !line.startsWith('>'))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/**
 * What you wrote in the editor, cleaned: only the few tags it makes
 * (shared/compose_html.ts), links only to web and mail addresses, no
 * styles. Pasted text is cleaned in the editor too; this is the wall.
 */
export function sanitizeComposedHtml(html: string) {
  return sanitizeHtml(html, {
    allowedTags: [...COMPOSE_TAGS],
    allowedAttributes: { a: ['href'], div: ['data-signature'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    transformTags: { h1: 'div', h2: 'div', h3: 'div', h4: 'div', h5: 'div', h6: 'div' },
    nonTextTags: ['style', 'script', 'textarea', 'option', 'noscript', 'title', 'head'],
  })
}

/** The HTML half of a message written in the editor, as sent. */
export function composedHtmlForSending(html: string) {
  const body = sanitizeComposedHtml(html)
    .replace(/<div data-signature="">/g, '<div>')
    .replace(
      /<blockquote>/g,
      '<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">'
    )
  return `<div style="font-family:sans-serif;font-size:14px;line-height:1.5">${body}</div>`
}

/**
 * The plain-text half of a message written in the editor: quotes as "> "
 * lines, list items as bullets, links followed by their address.
 */
export function composedHtmlToText(html: string) {
  const OPEN = '\u0001'
  const CLOSE = '\u0002'
  const prepared = sanitizeComposedHtml(html)
    // A line typed after text that isn't in a block of its own (as the
    // editor does after the first line) starts a new line too.
    .replace(
      /(?<!^|\n|<\/(?:div|p|ul|ol|li|blockquote)>|<br\s*\/?>|<(?:div|blockquote|li|ul|ol)>)<div>/gi,
      '\n<div>'
    )
    .replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/gi, (_all, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, '')
      const url = decodeEntities(href)
      return decodeEntities(text).trim() === url || !url ? label : `${label} (${href})`
    })
    .replace(/<blockquote>/gi, `\n${OPEN}`)
    .replace(/<\/blockquote>/gi, `${CLOSE}\n`)
    .replace(/<li>/gi, '\n• ')
    .replace(/<\/li>/gi, '')
    .replace(/<div><br\s*\/?><\/div>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  const text = decodeEntities(prepared)

  // Quote marks at the start of each line, by how deep in quotes its text is.
  let depth = 0
  const lines: string[] = []
  for (const raw of text.split('\n')) {
    let line = ''
    let at: number | null = null
    for (const char of raw) {
      if (char === OPEN) depth++
      else if (char === CLOSE) depth = Math.max(0, depth - 1)
      else {
        if (at === null && char.trim()) at = depth
        line += char
      }
    }
    const level = at ?? depth
    lines.push(level > 0 ? `${'> '.repeat(level)}${line.trimStart()}` : line)
  }
  return lines
    .map((line) => line.replace(/\s+$/, ''))
    .join('\n')
    .replace(/^(> )+$/gm, (m) => m.trimEnd())
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '')
}
