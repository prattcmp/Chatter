import { keyboardOpen } from '@shared/keyboard'

/**
 * Marks <html data-keyboard="open"> while an on-screen keyboard is up, for the
 * `keyboard-open:` variant (css/app.css). iOS keeps env(safe-area-inset-bottom)
 * at the home indicator's height even when the keyboard covers it, so padding
 * kept for the home indicator would otherwise show as a gap above the keyboard.
 */
export function watchKeyboard() {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  const update = () => {
    if (keyboardOpen(root.clientHeight, viewport.height, viewport.scale)) {
      root.dataset.keyboard = 'open'
    } else {
      delete root.dataset.keyboard
    }
  }
  viewport.addEventListener('resize', update)
  update()
}
