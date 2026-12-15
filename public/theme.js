// Runs before the page paints (a plain blocking script, so the CSP needs no
// inline code): applies the theme picked with the toggle, "light" or "dark",
// from localStorage (the iOS app, whose origin has no cookies) or the
// app_theme cookie. Anything else follows the OS. See frontend/lib/theme.ts.
;(function () {
  var theme = null
  try {
    theme = localStorage.getItem('app_theme')
  } catch (error) {}
  if (!theme) {
    var match = document.cookie.match(/(?:^|;\s*)app_theme=(light|dark)/)
    theme = match && match[1]
  }
  if (theme !== 'light' && theme !== 'dark') theme = 'system'
  document.documentElement.setAttribute('data-theme', theme)
  var scheme = document.querySelector('meta[name="color-scheme"]')
  if (scheme) scheme.setAttribute('content', theme === 'system' ? 'light dark' : theme)
})()
