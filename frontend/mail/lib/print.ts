/**
 * Printing a message: its headers and body, in a frame of its own that
 * runs no scripts (the body is the same cleaned HTML the app shows), then
 * the system's print dialog.
 */
import { formatAddressList } from '@shared/mail/addresses'
import type { FullMessage } from '~/mail/lib/mail'
import { MAIL_FRAME, fillMailFrame } from '~/mail/lib/mail_frame'
import { fullDate } from '~/mail/lib/format'

function escape(text: string) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const STYLES = `
  body{margin:24px;font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111}
  h1{font-size:18px;margin:0 0 12px}
  table.head{border-collapse:collapse;margin-bottom:16px}
  table.head th{text-align:left;padding:1px 12px 1px 0;color:#555;font-weight:600;vertical-align:top}
  .files{color:#555}
  .text{white-space:pre-wrap;overflow-wrap:anywhere}
  hr{border:0;border-top:1px solid #ccc;margin:12px 0 16px}
  img{max-width:100%;height:auto}`

export function printableHtml(message: FullMessage) {
  const rows: [string, string][] = [
    ['From', message.from ? formatAddressList([message.from]) : ''],
    ['To', formatAddressList(message.to)],
    ['Cc', formatAddressList(message.cc)],
    ['Date', fullDate(message.date)],
  ]
  const header = rows
    .filter(([, value]) => value)
    .map(([name, value]) => `<tr><th>${name}</th><td>${escape(value)}</td></tr>`)
    .join('')
  const files = message.attachments.length
    ? `<p class="files">Files: ${message.attachments.map((f) => escape(f.filename)).join(', ')}</p>`
    : ''
  const body = message.html ?? `<div class="text">${escape(message.textBody)}</div>`
  return `<h1>${escape(message.subject || '(No subject)')}</h1>
<table class="head">${header}</table>${files}<hr>${body}`
}

export function printMessage(message: FullMessage) {
  const frame = document.createElement('iframe')
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText =
    'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  frame.src = MAIL_FRAME
  frame.addEventListener('load', () => {
    try {
      const doc = fillMailFrame(frame, STYLES, printableHtml(message))
      if (doc) doc.title = message.subject || 'Message'
      frame.contentWindow?.focus()
      frame.contentWindow?.print()
    } finally {
      setTimeout(() => frame.remove(), 1000)
    }
  })
  document.body.append(frame)
}
