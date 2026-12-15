/**
 * The text size setting on this device (see shared/text_size.ts). Kept in
 * localStorage, which both the website and the iOS app have, and applied as
 * the --text-scale variable on <html>. Other tabs follow a change.
 */
import { readonly, ref } from 'vue'
import { TEXT_SIZE, TEXT_SIZE_KEY, normalizeTextSize, textScale } from '@shared/text_size'

function saved(): number {
  try {
    return normalizeTextSize(localStorage.getItem(TEXT_SIZE_KEY))
  } catch {
    // Storage unavailable: normal size.
    return TEXT_SIZE.normal
  }
}

const size = ref(saved())

/** The current size in percent (100 is normal). */
export const textSize = readonly(size)

function apply(value: number) {
  const root = document.documentElement.style
  if (value === TEXT_SIZE.normal) root.removeProperty('--text-scale')
  else root.setProperty('--text-scale', textScale(value))
}

/** Changes the size, here and in every other tab, and keeps it. */
export function setTextSize(value: number) {
  const next = normalizeTextSize(value)
  size.value = next
  apply(next)
  try {
    if (next === TEXT_SIZE.normal) localStorage.removeItem(TEXT_SIZE_KEY)
    else localStorage.setItem(TEXT_SIZE_KEY, String(next))
  } catch {
    // Storage unavailable: it lasts until the page is reloaded.
  }
}

/** Run once before the app mounts, so the first page is drawn at the right size. */
export function applySavedTextSize() {
  apply(size.value)
  // Another tab changed it (or storage was cleared: key is null).
  window.addEventListener('storage', (event) => {
    if (event.key !== TEXT_SIZE_KEY && event.key !== null) return
    size.value = saved()
    apply(size.value)
  })
}
