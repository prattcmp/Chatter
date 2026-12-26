import type { HttpContext } from '@adonisjs/core/http'

/**
 * The few pages the server shows a browser itself, outside the app: the
 * last step of signing in from the iOS or desktop app (/auth/app-callback)
 * and of connecting Gmail or Microsoft 365 (/mail/oauth/...). They look
 * like the app: its colors (frontend/css/app.css, in light and dark as the
 * system is; a browser can't know the theme picked inside the app), its
 * card, its buttons and Lato (public/fonts, stable paths).
 *
 * The style carries the request's nonce: in production the CSP allows no
 * other inline style (config/shield.ts), and these pages have no script.
 */

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** The app's colors and shapes, from frontend/css/app.css. */
const STYLE = `
@font-face{font-family:Lato;font-weight:400;font-display:swap;src:url(/fonts/lato-latin-400-normal.woff2) format('woff2')}
@font-face{font-family:Lato;font-weight:700;font-display:swap;src:url(/fonts/lato-latin-700-normal.woff2) format('woff2')}
:root{color-scheme:light dark;
--paper:light-dark(#f6f6fa,#0a0815);--card:light-dark(#ffffff,#120f22);
--ink:light-dark(#15112b,#ecebf6);--muted:light-dark(#6b6b82,#8d8ca5);
--line:light-dark(#ececf4,#1f1c34);--btn:light-dark(#4a63e8,#6a8cff);
--btn-fg:light-dark(#ffffff,#0a0815);--danger:light-dark(#c0392b,#e0685c)}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--paper);color:var(--ink)}
body{font:15px/1.55 Lato,system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;
display:flex;align-items:center;justify-content:center;min-height:100vh;padding:24px 16px}
main{width:100%;max-width:26rem;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
.logo{display:block;width:40px;height:40px;margin-bottom:16px}
h1{font-size:1.2rem;font-weight:700;margin:0 0 8px}
p{margin:0 0 12px;color:var(--muted)}
p strong{color:var(--ink)}
.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}
.button{display:inline-flex;align-items:center;justify-content:center;height:38px;padding:0 16px;border-radius:8px;
background:var(--btn);color:var(--btn-fg);font-weight:700;text-decoration:none}
.button.secondary{background:transparent;color:var(--ink);border:1px solid var(--line)}
.button:focus-visible{outline:2px solid var(--btn);outline-offset:2px}
.note{font-size:13px;margin-top:16px}
.danger{color:var(--danger)}`

type Action = { label: string; href: string; secondary?: boolean }

/**
 * A page: a title, paragraphs (HTML, escaped by the caller), buttons, an
 * optional small note, and optionally a link opened at once (meta refresh).
 */
export function plainPage(
  ctx: HttpContext,
  page: { title: string; body: string; actions?: Action[]; note?: string; refreshTo?: string }
) {
  const nonce = ctx.response.nonce
  const actions = page.actions?.length
    ? `<div class="actions">${page.actions
        .map(
          (a) =>
            `<a class="button${a.secondary ? ' secondary' : ''}" href="${escapeHtml(a.href)}">${escapeHtml(a.label)}</a>`
        )
        .join('')}</div>`
    : ''
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8" />` +
    `<meta name="viewport" content="width=device-width, initial-scale=1" />` +
    `<meta name="color-scheme" content="light dark" />` +
    `<title>${escapeHtml(page.title)} · Chatter</title>` +
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml" />` +
    (page.refreshTo
      ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(page.refreshTo)}" />`
      : '') +
    `<style${nonce ? ` nonce="${escapeHtml(nonce)}"` : ''}>${STYLE}</style></head>` +
    `<body><main><img class="logo" src="/favicon.svg" alt="" />` +
    `<h1>${escapeHtml(page.title)}</h1>${page.body}${actions}` +
    (page.note ? `<p class="note">${page.note}</p>` : '') +
    `</main></body></html>`
  )
}
